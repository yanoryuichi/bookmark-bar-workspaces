import type { Issue } from './types';

/** ユーザーに表示できる日本語メッセージを持つエラー */
export class UserError extends Error {
  readonly code: string;
  readonly issues: Issue[];

  constructor(code: string, message: string, issues: Issue[] = []) {
    super(message);
    this.name = 'UserError';
    this.code = code;
    this.issues = issues;
  }

  static fromIssues(code: string, lead: string, issues: Issue[]): UserError {
    const detail = issues.map((i) => `・${i.message}`).join('\n');
    return new UserError(code, detail ? `${lead}\n${detail}` : lead, issues);
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
