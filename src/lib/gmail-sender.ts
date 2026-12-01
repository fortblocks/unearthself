/**
 * The mailbox Chris signs into. PR2 implements this with his Google OAuth.
 * accountEmail is the Workspace user. The From header on a letter is the Badlands alias.
 */
export interface GmailSender {
  readonly accountEmail: string;
  readonly googleSub: string;
  sendRaw(rawRfc822Base64Url: string): Promise<{ id: string; threadId: string }>;
}
