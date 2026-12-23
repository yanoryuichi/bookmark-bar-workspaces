# Bookmark Bar Workspaces プライバシーポリシー / Privacy Policy

制定日 / Effective date: 2026-12-23

提供者 / Publisher: Creampan

## 日本語

### 1. 対象と利用目的

Bookmark Bar Workspaces（以下「本拡張機能」）は、同一のブラウザープロファイル内でブックマークバーの内容を用途別に切り替えるための拡張機能です。ブックマークの整理・切り替え、設定、対象の検証、バックアップ、中断からの復旧および復元のために利用者のデータを扱います。

### 2. 取り扱う情報

- 現在のプロファイル内のブックマーク全体（タイトル、URL、識別子、フォルダー構成、並び順など）を対象の特定や操作前後の検証のために一時的に読み取ります。切り替えでは対象のブックマークを移動し、復元では利用者の確認を経て対象のブックマークバーとワークスペース格納フォルダーの内容を置き換えます。
- 対象のブックマークバーと格納フォルダーの識別子、現在のワークスペース、共通項目や配置等の設定を保存します。
- 対象のブックマークバーと格納フォルダーの内容（タイトル、URL、フォルダー構成、並び順、参照用の識別子等）、設定、作成日時等をバックアップとして保存します。
- 操作の内容・進行状況・復旧用記録、解除した処理の履歴、直近の処理結果、復元処理に必要な復元元データ、およびデータの取り扱いへの同意の記録（説明の版と同意日時）を保存します。
- 利用者が選択した JSON バックアップファイルの内容を復元のために読み取ります。

利用者のアカウント登録は不要です。本拡張機能は閲覧履歴や Cookie を取得する権限を要求せず、ウェブページの内容、ログイン情報、パスワード、決済情報等を個別に収集しません。ただし、ブックマークのタイトルや URL などに、利用者自身が保存した個人情報や機密情報が含まれる場合があります。

### 3. 使用する権限

| 権限      | 使用目的                                                                           |
| --------- | ---------------------------------------------------------------------------------- |
| bookmarks | ブックマークの読み取り、対象の特定、切り替え時の移動、バックアップ、復旧および復元 |
| storage   | 設定、同意の記録、自動バックアップ、操作の記録および復元元データのローカル保存     |

初回の利用時に設定画面でデータの取り扱いを説明し、利用者が同意するまではブックマークを読み取ったり変更したりしません。同意しない場合は利用を開始せず、拡張機能を削除することもできます。

### 4. 保存場所およびセキュリティ

本拡張機能の設定、自動バックアップ、処理の記録等は、お使いの端末のブラウザープロファイル内にある拡張機能の保存領域（`chrome.storage.local`）に保存します。本拡張機能はこれらのデータに独自の暗号化を施していません。

利用者がバックアップをファイルとして保存する場合、対象のブックマークや設定等を含む読み取り可能な平文の JSON ファイルが生成されます。復元時には、利用者が指定したファイルを端末内で読み取ります。バックアップには個人情報や機密情報が含まれる可能性があるため、安全な場所に保存し、不用意に第三者へ共有したり公開したりしないでください。

### 5. 保存期間と削除

- 自動バックアップは原則として最新の5件を保持します。ただし、未完了の処理の復旧に必要なバックアップは、5件を超えて保持される場合があります。復旧に使用中でないバックアップは設定画面から個別に削除できます。
- 未完了の処理の記録や復元元データは復旧に必要な間保持します。不要になった復元元データは処理完了・取り消し等に伴い削除されます。解除等により履歴に退避した処理の記録は最新の5件まで保持し、直近の処理結果も保存します。
- 設定や同意の記録等の保存情報は利用中保持されます。拡張機能をアンインストールすると、拡張機能の保存領域に保存されたデータは削除されます。
- アンインストールしても、ブラウザー標準のブックマークと、利用者が保存した JSON ファイルは削除されません。必要に応じて利用者自身で管理・削除してください。

### 6. 外部送信および第三者への提供

本拡張機能は、取り扱うユーザーデータを開発者や外部サーバーに送信しません。開発者が拡張機能を通じて利用者のブックマーク等を受信したり閲覧したりすることはありません。データの販売、第三者への提供、広告配信、利用状況の分析・追跡、信用評価等への利用も行いません。

ブラウザーのブックマーク同期を利用している場合、ブックマークの移動や復元結果がブラウザーの同期機能によって他の端末に反映されることがあります。これは本拡張機能による外部送信ではありません。本拡張機能の設定や自動バックアップ等はブラウザーの同期機能によって同期されません。

### 7. Chrome ウェブストアのユーザーデータポリシー

本拡張機能は、Chrome API を通じて取得した情報を、本書に記載したブックマークバーの切り替えとその安全な運用という目的に限って使用します。Google API から取得した情報の利用について、[Chrome ウェブストアのユーザーデータポリシー（Limited Use 要件を含む）](https://developer.chrome.com/docs/webstore/program-policies/limited-use)に従います。

### 8. お問い合わせ

本拡張機能やデータの取り扱いに関するお問い合わせは、提供者 Creampan（creampan2026@gmail.com）までお願いします。お問い合わせに際して利用者が送信した連絡先や内容は、その問い合わせへの対応に使用します。

不具合報告・機能提案は [GitHub Issues](https://github.com/yanoryuichi/bookmark-bar-workspaces/issues) でも受け付けます。GitHub Issues は公開されるため、個人情報、機密情報、実際のブックマークやバックアップファイルを投稿しないでください。

### 9. ポリシーの変更

本拡張機能のデータの取り扱いに変更がある場合は、このポリシーを更新します。利用者の同意が必要となる変更については、本拡張機能内で変更内容を説明し、同意を得てから変更後の取り扱いを行います。

詳細な操作方法は[ユーザーガイド](docs/USER_GUIDE.md)をご参照ください。

---

## English

### 1. Scope and purpose

Bookmark Bar Workspaces (the “Extension”) allows users to switch the contents of the bookmark bar between workspaces within the same browser profile. It handles user data to organize and switch bookmarks, maintain settings, verify the affected bookmarks, create backups, recover from interruptions, and restore backups.

### 2. Information handled

- The Extension temporarily reads all bookmarks in the current profile, including titles, URLs, identifiers, folder structure, and ordering, to identify the relevant bookmarks and verify operations. Switching moves the affected bookmarks. Restoring a backup replaces the contents of the selected bookmark bar and workspace container folder after user confirmation.
- It saves settings such as the identifiers of the selected bookmark bar and container folder, the current workspace, shared items, and layout.
- It stores backups containing the selected bookmark bar and container folder contents, including titles, URLs, folder structure, ordering, reference identifiers, settings, and creation time.
- It saves operation details and progress, recovery records, archived records of dismissed operations, the most recent operation result, source data needed for restoration, and records of consent (the disclosure version and time of acceptance).
- It reads JSON backup files selected by the user for restoration.

No account registration is required. The Extension does not request permission to access browsing history or cookies, and does not separately collect webpage content, login details, passwords, or payment information. However, bookmark titles and URLs may contain personal or confidential information saved by the user.

### 3. Permissions

| Permission | Purpose                                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| bookmarks  | Read bookmarks, identify relevant bookmarks, move them when switching, and provide backup, recovery, and restoration. |
| storage    | Store settings, consent records, automatic backups, operation records, and restoration source data locally.           |

The Extension explains its data handling in the settings page before first use. It does not read or modify bookmarks until the user consents. Users who do not consent can refrain from using the Extension or uninstall it.

### 4. Storage and security

Settings, automatic backups, operation records, and related data are stored in the Extension's local storage area (`chrome.storage.local`) within the browser profile on the user's device. The Extension does not independently encrypt this data.

When users export a backup, the Extension generates a readable, unencrypted JSON file containing the relevant bookmarks, settings, and related data. It reads user-selected files locally when restoring a backup. Backups may contain personal or confidential information. Store them securely and avoid unintended third-party sharing or public disclosure.

### 5. Retention and deletion

- The five newest automatic backups are normally retained. Backups needed to recover unfinished operations may be retained beyond this limit. Users can delete individual backups that are not required for recovery through the settings page.
- Records of unfinished operations and restoration source data are retained as needed for recovery. Unneeded restoration source data is removed as operations are completed or cancelled. The five newest archived operation records and the latest operation result are retained.
- Settings, consent records, and related stored data remain available during use. Uninstalling the Extension removes data stored in its local storage area.
- Uninstalling the Extension does not delete the browser's bookmarks or JSON backup files saved by the user. Users can manage or delete those separately.

### 6. External transmission and sharing

The Extension does not send user data to its developer or external servers. The developer does not receive or view users' bookmarks through the Extension. The Extension does not sell or share this data with third parties, or use it for advertising, analytics, tracking, or credit assessment.

If browser bookmark synchronization is enabled, the browser's own synchronization feature may propagate bookmark moves or restoration results to other devices. This is not an external transmission by the Extension. The Extension's settings and automatic backups are not synchronized by that feature.

### 7. Chrome Web Store User Data Policy

The Extension uses information obtained through Chrome APIs solely for its disclosed purpose of switching bookmark bar contents and operating that feature safely. Its use of information obtained from Google APIs adheres to the [Chrome Web Store User Data Policy, including the Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use).

### 8. Contact

For questions about the Extension or its data handling, contact its publisher, Creampan, at creampan2026@gmail.com. Contact details and information voluntarily submitted in an inquiry are used to respond to that inquiry.

Bug reports and feature requests may also be submitted through [GitHub Issues](https://github.com/yanoryuichi/bookmark-bar-workspaces/issues). Issues are public; do not post personal or confidential information, actual bookmarks, or backup files.

### 9. Changes to this policy

This policy will be updated if the Extension's data handling changes. When a change requires user consent, the Extension will explain that change and obtain consent before applying the changed data-handling practices.

See the [user guide](docs/USER_GUIDE.md) for detailed usage instructions.
