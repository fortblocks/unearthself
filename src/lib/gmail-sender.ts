export interface GmailSender {
  readonly accountEmail: string;
  readonly googleSub: string;
  sendRaw(rawRfc822Base64Url: string): Promise<{ id: string; threadId: string }>;
}
