import { describe, expect, it } from 'vitest';
import { classifyChildren, listWorkspaces } from '../src/domain/classify';
import { checkFixedOrder, inspect } from '../src/domain/inspect';
import { planSwitch } from '../src/domain/plan';
import { TreeIndex, type BNode } from '../src/domain/tree';
import type { LayoutItem, Settings } from '../src/shared/types';
import { FakeBookmarks } from './fakes/fakeBookmarks';
import { configuredScenario, settingsOf } from './helpers';

const node = (id: string, title: string, folder = true): BNode =>
  folder ? { id, title, children: [] } : { id, title, url: `https://x/${id}` };

describe('FakeBookmarks（Chrome の move 挙動の再現）', () => {
  it('同一親内で後ろへ移動すると、取り除く前のインデックスとして解釈される', async () => {
    const f = FakeBookmarks.standard();
    const ids = ['a', 'b', 'c', 'd'].map((t) => f.bookmark('1', t));
    await f.move(ids[0]!, { parentId: '1', index: 3 });
    expect(f.titles('1')).toEqual(['b', 'c', 'a', 'd']);
  });

  it('同じ位置・直後への移動は何もしない', async () => {
    const f = FakeBookmarks.standard();
    const ids = ['a', 'b', 'c'].map((t) => f.bookmark('1', t));
    await f.move(ids[1]!, { parentId: '1', index: 2 });
    expect(f.titles('1')).toEqual(['a', 'b', 'c']);
  });

  it('範囲外のインデックス・ルートの移動・子孫への移動はエラー', async () => {
    const f = FakeBookmarks.standard();
    const a = f.folder('1', 'a');
    const b = f.folder(a, 'b');
    await expect(f.move(a, { parentId: '2', index: 5 })).rejects.toThrow();
    await expect(f.move('1', { parentId: '2' })).rejects.toThrow();
    await expect(f.move(a, { parentId: b })).rejects.toThrow();
  });

  it('create は新しい ID を発行し URL を正規化する', async () => {
    const f = FakeBookmarks.standard(500);
    const n = await f.create({ parentId: '1', title: 'x', url: 'https://Example.com' });
    expect(n.id).toBe('500');
    expect(n.url).toBe('https://example.com/');
    await expect(f.create({ parentId: '1', title: 'bad', url: 'not a url' })).rejects.toThrow();
  });
});

describe('分類規則', () => {
  const layout: LayoutItem[] = [
    { type: 'common', id: 'c1' },
    { type: 'slot', name: 'Tools' },
    { type: 'slot', name: 'Guides' },
  ];

  it('共通 ID → スロット名のフォルダー → それ以外は自由領域', () => {
    const c = classifyChildren(
      [
        node('c1', 'Start Page', false),
        node('s1', 'Tools'),
        node('x', 'Tools', false),
        node('f', 'Other'),
      ],
      layout,
    );
    expect(c.common.map((n) => n.id)).toEqual(['c1']);
    expect(c.slots.get('Tools')?.map((n) => n.id)).toEqual(['s1']);
    // 同名の個別ブックマークは自由領域（T10）
    expect(c.free.map((n) => n.id)).toEqual(['x', 'f']);
  });

  it('スロット名は完全一致（正規化しない）', () => {
    const exactNames: LayoutItem[] = [
      { type: 'slot', name: '☀️' },
      { type: 'slot', name: 'Café' },
    ];
    const entries = [node('a', '☀'), node('b', '☀️ '), node('c', 'Cafe\u0301')];
    const c = classifyChildren(entries, exactNames);
    expect(c.slots.size).toBe(0);
  });

  it('共通項目と同名の別 ID は共通と判定しない', () => {
    const c = classifyChildren(
      [node('other', 'Start Page', false)],
      [{ type: 'common', id: 'c1' }],
    );
    expect(c.free.map((n) => n.id)).toEqual(['other']);
  });

  it('固定項目の相対順。自由領域が途中にあってもよい', () => {
    const ok = [node('c1', 'G', false), node('f1', 'free'), node('s1', 'Guides')];
    expect(checkFixedOrder(ok, layout, classifyChildren(ok, layout))).toEqual([]);
    const ng = [node('s1', 'Guides'), node('c1', 'G', false)];
    expect(checkFixedOrder(ng, layout, classifyChildren(ng, layout))[0]?.code).toBe(
      'ORDER_MISMATCH',
    );
  });

  it('自由領域の後ろ（末尾）に新しく作られた可変フォルダーは許容する', () => {
    const tail = [
      node('c1', 'G', false),
      node('s2', 'Guides'),
      node('f1', 'free', false),
      node('s1', 'Tools'),
    ];
    expect(checkFixedOrder(tail, layout, classifyChildren(tail, layout))).toEqual([]);
    // 固定領域内での入れ替えは不整合
    const swapped = [
      node('c1', 'G', false),
      node('s2', 'Guides'),
      node('s1', 'Tools'),
      node('f1', 'free', false),
    ];
    expect(checkFixedOrder(swapped, layout, classifyChildren(swapped, layout))[0]?.code).toBe(
      'ORDER_MISMATCH',
    );
  });
});

describe('ワークスペース一覧', () => {
  it('同名のワークスペースは並び位置を補足表示し、直下のブックマークは含めない', async () => {
    const f = FakeBookmarks.standard();
    const ws = f.folder('2', 'WS');
    f.folder(ws, 'A');
    f.bookmark(ws, 'not a workspace');
    f.folder(ws, 'A');
    const tree = new TreeIndex(await f.getTree());
    const list = listWorkspaces(tree, ws);
    expect(list.map((w) => w.label)).toEqual(['A（1番目）', 'A（2番目）']);
  });
});

describe('移動計画', () => {
  it('計画のシミュレーション結果が実際の move の結果と一致する', async () => {
    const s = await configuredScenario();
    const settings: Settings = settingsOf(s);
    const tree = new TreeIndex(await s.fake.getTree());
    expect(inspect(tree, settings).issues).toEqual([]);
    const plan = planSwitch(tree, settings, s.ids.projects);
    for (const step of plan.steps) {
      await s.fake.move(step.id, { parentId: step.toParentId, index: step.toIndex });
    }
    expect(s.fake.childIds(s.BAR)).toEqual(plan.expected.bar);
    expect(s.fake.childIds(s.ids.work)).toEqual(plan.expected.from);
    expect(s.fake.childIds(s.ids.projects)).toEqual([]);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Reading',
      'Archive',
      'Project Tracker',
      'Team Chat',
      'Design Notes',
    ]);
  });
});
