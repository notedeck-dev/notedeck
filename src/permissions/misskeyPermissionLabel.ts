import { i18n } from '@/i18n'

/**
 * Misskey の権限キー (`write:notes` など。プラグイン / ウィジェットが宣言する) の表示名。
 * 辞書 (`_misskeyPermissions`) に無いキーは隠さずそのまま出す
 */
export function misskeyPermissionLabel(kind: string): string {
  return i18n.byKey(`_misskeyPermissions.${kind}`) ?? kind
}
