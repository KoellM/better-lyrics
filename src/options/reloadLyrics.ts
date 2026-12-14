import { warnCore } from "@core/logger";

export const reloadYouTubeMusicLyrics = async (): Promise<void> => {
  const tabs = await chrome.tabs.query({ url: "https://music.youtube.com/*" });
  const results = await Promise.allSettled(
    tabs.flatMap(tab => (tab.id == null ? [] : [chrome.tabs.sendMessage(tab.id, { action: "reloadLyrics" })]))
  );
  for (const result of results) {
    if (result.status === "rejected") warnCore("reloadLyrics send failed:", result.reason);
  }
};
