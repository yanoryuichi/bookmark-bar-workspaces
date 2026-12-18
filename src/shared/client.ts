// UI → Service Worker のメッセージ送信。UI からブックマークを直接変更しない。
import type { RequestMap, RequestType, Response } from './messages';

export class ClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function call<K extends RequestType>(
  type: K,
  payload: RequestMap[K]['req'],
): Promise<RequestMap[K]['res']> {
  const res = (await chrome.runtime.sendMessage({ type, payload })) as
    Response<RequestMap[K]['res']> | undefined;
  if (!res)
    throw new ClientError('NO_RESPONSE', '拡張機能のバックグラウンド処理から応答がありません。');
  if (!res.ok) throw new ClientError(res.error.code, res.error.message);
  return res.data;
}
