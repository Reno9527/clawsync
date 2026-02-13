import { App, TFile, Notice, normalizePath, requestUrl } from "obsidian";
import { VpsLogSyncSettings } from "./settings";

export interface SyncRecord {
  [date: string]: {
    syncedAt: string;     // 上次同步时间 (ISO)
    lastModified: string; // 服务端文件 mtime
  };
}

/** nginx autoindex json 返回的单个文件条目 */
interface RemoteFileEntry {
  name: string;
  type: "file" | "directory";
  mtime: string;  // HTTP 日期格式
  size: number;
}

export class LogSyncer {
  private records: SyncRecord;
  private saveRecords: (records: SyncRecord) => Promise<void>;

  constructor(
    private app: App,
    private settings: VpsLogSyncSettings,
    records: SyncRecord,
    saveRecords: (records: SyncRecord) => Promise<void>
  ) {
    this.records = records;
    this.saveRecords = saveRecords;
  }

  /**
   * 全量对比同步：
   * 1. 获取远程文件列表
   * 2. 与本地同步记录对比 mtime
   * 3. 仅下载新增或修改的文件
   */
  async sync(): Promise<{ synced: number; skipped: number; total: number }> {
    // 1. 获取远程文件列表
    const remoteFiles = await this.fetchFileList();

    // 只关心 .md 文件
    const mdFiles = remoteFiles.filter(
      (f) => f.type === "file" && f.name.endsWith(".md")
    );

    const stats = { synced: 0, skipped: 0, total: mdFiles.length };

    // 2. 逐个对比
    for (const file of mdFiles) {
      const date = file.name.replace(/\.md$/, "");
      const record = this.records[date];

      // 有记录且 mtime 未变 → 跳过
      if (record && record.lastModified === file.mtime) {
        stats.skipped++;
        continue;
      }

      // 3. 下载并写入
      const content = await this.fetchFile(file.name);
      if (!content.trim()) {
        stats.skipped++;
        continue;
      }

      await this.writeToDaily(date, content);

      // 4. 更新同步记录
      this.records[date] = {
        syncedAt: new Date().toISOString(),
        lastModified: file.mtime,
      };
      stats.synced++;
    }

    // 批量保存记录
    await this.saveRecords(this.records);
    return stats;
  }

  /**
   * 同步单个日期（手动触发用，强制重新下载）
   */
  async syncDate(date: string): Promise<"synced" | "empty"> {
    const fileName = `${date}.md`;
    const content = await this.fetchFile(fileName);

    if (!content.trim()) {
      return "empty";
    }

    await this.writeToDaily(date, content);

    this.records[date] = {
      syncedAt: new Date().toISOString(),
      lastModified: new Date().toUTCString(),
    };
    await this.saveRecords(this.records);

    return "synced";
  }

  /** 获取远程文件列表（nginx autoindex json） */
  private async fetchFileList(): Promise<RemoteFileEntry[]> {
    const baseUrl = this.settings.vpsUrl.replace(/\/+$/, "");
    const url = `${baseUrl}/logs/?_t=${Date.now()}`;

    const response = await requestUrl({
      url,
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.settings.apiToken}`,
        "Cache-Control": "no-cache, no-store",
        Pragma: "no-cache",
      },
    });

    return response.json as RemoteFileEntry[];
  }

  /** 下载单个文件内容 */
  private async fetchFile(fileName: string): Promise<string> {
    const baseUrl = this.settings.vpsUrl.replace(/\/+$/, "");
    const url = `${baseUrl}/logs/${fileName}?_t=${Date.now()}`;

    try {
      const response = await requestUrl({
        url,
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.settings.apiToken}`,
          "Cache-Control": "no-cache, no-store",
          Pragma: "no-cache",
        },
      });
      return response.text;
    } catch (e: unknown) {
      if (e && typeof e === "object" && "status" in e && (e as { status: number }).status === 404) {
        return "";
      }
      throw e;
    }
  }

  private static readonly MARKER_START = "<!--vps-log-start-->";
  private static readonly MARKER_END = "<!--vps-log-end-->";

  /** 将内容写入每日笔记 */
  private async writeToDaily(date: string, logContent: string): Promise<void> {
    const filePath = this.getDailyNotePath(date);
    const file = this.app.vault.getAbstractFileByPath(filePath);

    const wrappedContent = `${LogSyncer.MARKER_START}\n${logContent.trimEnd()}\n${LogSyncer.MARKER_END}`;

    if (!file) {
      await this.ensureFolder(filePath);
      const content = `# ${date}\n\n${this.settings.sectionHeading}\n\n${wrappedContent}\n`;
      await this.app.vault.create(filePath, content);
    } else if (file instanceof TFile) {
      const existing = await this.app.vault.read(file);
      const updated = this.mergeSectionContent(existing, wrappedContent);
      await this.app.vault.modify(file, updated);
    }
  }

  /**
   * 从日期字符串 (YYYY-MM-DD) 解析出路径
   * 模板示例: "0. 周期笔记/YYYY/Daily/MM/YYYY-MM-DD"
   * 结果示例: "0. 周期笔记/2026/Daily/01/2026-01-18.md"
   */
  private getDailyNotePath(date: string): string {
    const [yyyy, mm, dd] = date.split("-");
    const path = this.settings.dailyNotePath
      .replace(/YYYY/g, yyyy)
      .replace(/MM/g, mm)
      .replace(/DD/g, dd);
    return normalizePath(`${path}.md`);
  }

  formatDate(d: Date): string {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  private async ensureFolder(filePath: string): Promise<void> {
    const folder = filePath.substring(0, filePath.lastIndexOf("/"));
    if (!folder) return;

    const parts = folder.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  private mergeSectionContent(existing: string, wrappedContent: string): string {
    const heading = this.settings.sectionHeading;

    // 优先用标记匹配：从 <!--vps-log-start--> 到 <!--vps-log-end-->
    const markerPattern = new RegExp(
      `${LogSyncer.MARKER_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${LogSyncer.MARKER_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`
    );

    const replaced = existing.replace(markerPattern, wrappedContent);
    if (replaced !== existing) {
      return replaced;
    }

    // 无标记（首次或旧格式），追加到末尾
    return `${existing.trimEnd()}\n\n${heading}\n\n${wrappedContent}\n`;
  }
}
