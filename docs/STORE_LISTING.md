# Chrome ウェブストア掲載情報

Chrome ウェブストアの初回登録で使用する掲載情報、画像素材、スクリーンショットの撮影手順をまとめます。配布地域・公開範囲などの公開設定は [#9](https://github.com/yanoryuichi/bookmark-bar-workspaces/issues/9) で扱います。

## 1. 掲載情報

| 項目                                 | 設定内容                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------- |
| 拡張機能名                           | Bookmark Bar Workspaces                                                     |
| パブリッシャー                       | Creampan                                                                    |
| 言語                                 | 日本語                                                                      |
| カテゴリー                           | Functionality & UI（機能と UI）                                             |
| ホームページ URL                     | https://github.com/yanoryuichi/bookmark-bar-workspaces                      |
| サポート URL                         | https://github.com/yanoryuichi/bookmark-bar-workspaces/issues               |
| プライバシーポリシー URL             | https://github.com/yanoryuichi/bookmark-bar-workspaces/blob/main/PRIVACY.md |
| 公式 URL（所有権を確認済みのサイト） | 未設定                                                                      |
| 成人向けコンテンツ                   | なし                                                                        |

### 短い説明文

`public/manifest.json` の `description` と同じ文です（132 文字以内）。変更する場合は両方を更新します。

```text
Chromeのブックマークバーを仕事・プライベート・勉強などの用途別に切り替えます。共通項目は残したまま、必要なブックマークだけを表示できます。
```

### 詳細説明文

```text
Bookmark Bar Workspaces は、同じ Chrome プロファイルのまま、ブックマークバーを用途別に切り替える拡張機能です。

仕事、プライベート、勉強など、複数の用途で Chrome を使っているときに、必要なブックマークを使いやすい位置に表示できます。ログイン状態やタブ、ブラウザープロファイルを切り替える必要はありません。

■ 主な機能
・ワークスペースの切り替え：初期設定後、ツールバーの拡張機能アイコンから使いたいワークスペースを選択できます。
・共通項目：よく使うブックマークやフォルダーを、どのワークスペースでも表示できます。
・用途別の項目：同名のフォルダーを決めた順序に表示したり、用途別のブックマークやフォルダーをバーの右側に表示したりできます。
・標準のブックマーク管理：Chrome のブックマークマネージャーでワークスペースを追加・編集できます。
・バックアップと復元：対象のブックマークと拡張機能の設定を自動バックアップし、JSON ファイルでの保存・復元もできます。

■ はじめ方
1. Chrome のブックマークマネージャーで、ワークスペースを格納するフォルダーと用途別のフォルダーを作成します。
2. 拡張機能の設定画面でデータの取り扱いを確認し、格納フォルダー、現在のブックマークバーの所属ワークスペース、共通項目などを指定します。
3. 設定を保存し、拡張機能アイコンからワークスペースを切り替えます。

■ 注意事項とデータの取り扱い
切り替えでは Chrome の実際のブックマークを移動します。復元は対象のブックマークバーと格納フォルダー全体の内容を置き換えます。初めて使う際はテスト用プロファイルで試し、普段使うブックマークを Chrome 標準のエクスポート機能でバックアップしてください。

拡張機能はブックマーク情報を外部サーバーに送信しません。拡張機能の設定と自動バックアップは端末内に保存されます。JSON バックアップにはブックマーク情報が平文で含まれるため、安全な場所に保管してください。Chrome 自体のブックマーク同期を利用している場合、切り替えや復元の結果が他の端末にも反映されますが、拡張機能の設定は同期されません。

対応環境：Chrome 134 以降
対応言語：日本語
利用料金：無料

使い方・ソースコード：
https://github.com/yanoryuichi/bookmark-bar-workspaces
```

## 2. 画像素材

### ストアアイコン

`public/icons/icon128.png`（128×128 の PNG）を使用します。中央の 96×96 に図柄を描画し、外側に各 16px の透明余白を設けています。変更する場合は `scripts/generate-icons.mjs` を編集し、`npm run icons` で再生成します。

### スクリーンショット

`docs/store-assets/` に置きます。1枚以上が必須で、最大5枚まで登録できます。

| ファイル                                         | 内容                                                                                               | 状態     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------- | -------- |
| `docs/store-assets/01-workspace-switcher.png`    | ブラウザー画面、ブックマークバー、開いたポップアップ、現在のワークスペースのチェック（メイン画像） | 撮影済み |
| `docs/store-assets/02-bookmark-bar-settings.png` | 設定画面の「ブックマークバー」タブ。共通項目、ワークスペース別の基本項目、追加項目                 | 撮影済み |
| `docs/store-assets/03-workspace-folders.png`     | Chrome 標準のブックマークマネージャー。格納フォルダーとワークスペース                              | 撮影済み |
| `docs/store-assets/04-backup-restore.png`        | 設定画面の「バックアップ・復元」タブ。JSON の保存・復元と自動バックアップの一覧                    | 撮影済み |

画像の条件は次のとおりです。

- 1280×800 px の不透明な PNG。四隅の角丸加工、外枠、余白を付けない。
- 現行版の実際の画面を撮影する。縦横比を変える拡大・縮小はしない。
- `docs/images/` の画像は説明用であり寸法も異なるため、流用しない。
- 架空のブックマークだけを使い、個人名、メールアドレス、実在の顧客名、PC のパスを含めない。

440×280・1400×560 のプロモーション画像と動画は任意のため、初回は用意しません。

## 3. スクリーンショットの撮影手順

Windows 版 Google Chrome を、普段のデータとは別のユーザーデータフォルダー `.local/chrome-user-data/` で起動して撮影します。普段の Chrome を閉じたり、設定を変更したりする必要はありません。

> [!WARNING]
> `.local/` には Chrome のユーザーデータが入ります。Git への追加（`git add -f` を含む）やアップロードはしないでください。`git clean -xfd` を実行すると撮影環境も削除されます。残す場合は `git clean -xfd -e .local` を使います。

### 3.1 起動する

撮影用の拡張機能を先にビルドします。

```powershell
npm run build
```

続けて、リポジトリのルートで次の PowerShell コマンドを実行します。`.local/` が Git の除外対象でない場合は起動せずに中止します。

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $repo = (Get-Location).ProviderPath
  if (-not (Test-Path -LiteralPath (Join-Path $repo 'public/manifest.json'))) {
    throw 'リポジトリのルートで実行してください。'
  }
  git check-ignore -q .local/chrome-user-data
  if ($LASTEXITCODE -ne 0) { throw '.local/ が Git の除外対象になっていません。' }

  $chrome = 'HKCU:', 'HKLM:' |
    ForEach-Object { "$_\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" } |
    Where-Object { Test-Path $_ } |
    ForEach-Object { (Get-Item $_).GetValue('') } |
    Select-Object -First 1
  if (-not $chrome) { throw 'Google Chrome が見つかりません。' }

  $userData = Join-Path $repo '.local\chrome-user-data'
  New-Item -ItemType Directory -Force $userData | Out-Null
  Start-Process -FilePath $chrome -ArgumentList @(
    "--user-data-dir=`"$userData`""
    '--no-first-run'
    '--no-default-browser-check'
    '--lang=ja'
    '--force-device-scale-factor=1'
    '--window-position=0,0'
    '--window-size=1296,809'
    'chrome://version'
  )
}
```

開いた `chrome://version` の「プロフィール パス」が、リポジトリ内の `.local\chrome-user-data\Default` であることを確認します。**異なる場合は普段の Chrome を操作している可能性があるため、作業を中止してください。** `chrome://version` が自動で開かない場合は、アドレスバーに入力します。

### 3.2 初回の準備

2回目以降は不要です。Chrome へのログインと同期は行わないでください。

1. `chrome://extensions` で「デベロッパー モード」をオンにし、「パッケージ化されていない拡張機能を読み込む」でリポジトリの `dist` フォルダーを指定します。
2. Bookmark Bar Workspaces をツールバーにピン留めし、ブックマークバーを常に表示する設定にします。
3. Chrome の「設定」→「デザイン」でモードを「ライト」にします。
4. ブックマークマネージャーで、次のダミーデータを作成します。ブックマークの URL には `https://example.com/` を使い、フォルダーの中にも架空のブックマークを1件以上入れます。末尾が `/` の項目はフォルダーです。

   ```text
   ブックマーク バー
     メール, よく見る/, ニュース/, 資料/, 取引先B/, 仕事2チャット
   その他のブックマーク
     Workspaces/
       プライベート/  ニュース/, 買い物/, プライベートカレンダー
       仕事1/         資料/, 取引先A/, 仕事1チャット, 仕事1カレンダー
       仕事2/         （空）← 現在のブックマークバーの所属ワークスペース
       勉強/          ニュース/, 資料/, 学習記録
   ```

5. [ユーザーガイドの初期設定](USER_GUIDE.md#3-初期設定)に従い、格納フォルダーに `Workspaces`、所属ワークスペースに「仕事2」を指定します。「メール」「よく見る」を共通の基本項目、「ニュース」「資料」をワークスペース別の基本項目、「取引先B」「仕事2チャット」を追加項目として保存します。
6. ポップアップから プライベート → 勉強 → 仕事1 の順に切り替えます。自動バックアップの一覧に履歴が並び、「仕事1」が選択された状態になります。

### 3.3 撮影する

どの画像も「仕事1」を選択した状態で撮影します。

| 画像 | 表示する画面                                                                                                                                        |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01   | `about:blank` を開き、拡張機能のアイコンをクリックしてポップアップを開く（ページのズームは 100%。設定画面のズームがポップアップにも反映されるため） |
| 02   | 設定画面の「ブックマークバー」タブ。すべての項目が収まるようにする（ズームの目安は 75%）                                                            |
| 03   | `chrome://bookmarks` で `Workspaces` を選択し、4つのワークスペースを表示する                                                                        |
| 04   | 設定画面の「バックアップ・復元」タブ。保存・復元のボタンと自動バックアップの一覧が収まるようにする（ズームの目安は 80%）                            |

1. 不要なタブ、通知、起動時の案内を閉じます。
2. `PrtScn` キーで画面全体をコピーし、ペイントなどに貼り付けて `.local/captures/` に PNG で保存します。ポップアップは別ウィンドウとして扱われるため、`Alt+PrtScn` では一緒に撮影できない場合があります。画面全体の画像にはほかのウィンドウが写り得るため、`.local/` の外に保存しないでください。
3. 保存した画像で、影を除いた Chrome のウィンドウの左上の座標と、幅・高さを確認します。Windows 10 ではウィンドウの周囲に 1px の枠線があるため、枠線を含めて 1282×802 にし、内側の 1280×800 を切り出します。大きさが異なる場合は、撮影専用 Chrome のウィンドウをすべて閉じ、起動コマンドの `--window-size` を差の分だけ増減して撮り直します。見えない枠の幅が環境によって異なるため、`1296,809` は目安です。
4. 次のコマンドで 1280×800 に切り出します。`$name`、`$x`、`$y` は、ファイル名と手順3で確認した左上の座標（枠線の内側）に変更します。拡大・縮小はせず、透過のない PNG で保存します。

   ```powershell
   & {
     $ErrorActionPreference = 'Stop'
     $name = '01-workspace-switcher.png'
     $x = 8
     $y = 1

     Add-Type -AssemblyName System.Drawing
     $repo = (Get-Location).ProviderPath
     $outDir = Join-Path $repo 'docs\store-assets'
     New-Item -ItemType Directory -Force $outDir | Out-Null
     $source = [System.Drawing.Bitmap]::new((Join-Path $repo ".local\captures\$name"))
     try {
       if ($x + 1280 -gt $source.Width -or $y + 800 -gt $source.Height) {
         throw '切り出し範囲が元の画像からはみ出しています。'
       }
       $area = [System.Drawing.Rectangle]::new($x, $y, 1280, 800)
       $format = [System.Drawing.Imaging.PixelFormat]::Format24bppRgb
       $image = $source.Clone($area, $format)
       try {
         $image.Save((Join-Path $outDir $name), [System.Drawing.Imaging.ImageFormat]::Png)
       } finally { $image.Dispose() }
     } finally { $source.Dispose() }
   }
   ```

Chrome に管理ポリシーが設定された PC では、ブックマークマネージャーの左下に「お使いのブラウザは組織によって管理されています」と表示されます。03 の撮影時だけウィンドウを縦に 140px ほど伸ばし、この表示を含まない上側の 1280×800 を切り出します。

Windows 11 ではウィンドウの四隅が丸く表示され、背景が写り込みます。その場合は `--window-size` を少し大きくし、角丸部分を避けた内側の 1280×800 を切り出します。

### 3.4 撮影した画像を確認する

- [ ] 4枚とも 1280×800 の不透明な PNG で、余白、背景、ほかのウィンドウが写っていない
- [ ] 現行版の画面と一致し、文字を読み取れる
- [ ] 個人名、メールアドレス、アカウントの画像、実在のブックマーク、PC のパスが写っていない
- [ ] 「2. 画像素材」の表の「状態」を更新した
- [ ] `git status` に `.local/` のファイルが表示されない

### 3.5 再利用する

`.local/chrome-user-data/` を残しておけば、拡張機能、ダミーデータ、設定を保持したまま再撮影できます。

1. 撮影専用 Chrome が起動中なら、そのウィンドウをすべて閉じます。起動したままでは、`--window-size` などの指定が反映されません。
2. `npm run build` を実行し、3.1 のコマンドで起動してプロフィール パスを確認します。
3. `chrome://extensions` で Bookmark Bar Workspaces の再読み込みボタンを押します。リポジトリや `dist` を別の場所に移すと別の拡張機能として扱われるため、読み込みと初期設定をやり直します。
4. 「仕事1」が選択されていることを確認し、3.3 の手順で撮影します。

最初からやり直す場合は、撮影専用 Chrome を閉じてから `.local/chrome-user-data/` だけを削除します。

## 4. 申請前の確認

- [ ] 短い説明文が `public/manifest.json` の `description` と一致している
- [ ] 掲載内容が現行版の機能・画面と一致している
- [ ] プライバシーポリシーとホームページの URL をログインなしで閲覧できる
- [x] スクリーンショットが揃っている
- [x] `npm run package` で作成した ZIP に、`docs/` や `.local/` のファイルが含まれていない
- [ ] アップロードする ZIP の SHA-256 が [0.1.0 の確認記録](RELEASE_0.1.0.md)と一致している

## 参考

- [ストアの掲載情報](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)
- [画像の要件](https://developer.chrome.com/docs/webstore/images)
- [manifest の description](https://developer.chrome.com/docs/extensions/reference/manifest/description)
