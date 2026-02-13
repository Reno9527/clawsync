import { Notice, Plugin } from "obsidian";
import {
  VpsLogSyncSettings,
  DEFAULT_SETTINGS,
  VpsLogSyncSettingTab,
} from "./settings";
import { LogSyncer, SyncRecord } from "./sync";

interface PluginData {
  settings: VpsLogSyncSettings;
  syncRecords: SyncRecord;
}

export default class VpsLogSyncPlugin extends Plugin {
  settings: VpsLogSyncSettings = DEFAULT_SETTINGS;
  syncRecords: SyncRecord = {};

  async onload() {
    await this.loadPluginData();

    this.addSettingTab(new VpsLogSyncSettingTab(this.app, this));

    this.addCommand({
      id: "sync-vps-logs",
      name: "Sync VPS Logs",
      callback: () => this.runSync(),
    });

    this.addCommand({
      id: "sync-vps-logs-today",
      name: "Sync VPS Logs (Force Today)",
      callback: () => this.syncSingleDay(0),
    });

    this.addCommand({
      id: "sync-vps-logs-yesterday",
      name: "Sync VPS Logs (Force Yesterday)",
      callback: () => this.syncSingleDay(-1),
    });

    if (this.settings.autoSyncOnStartup) {
      this.app.workspace.onLayoutReady(() => {
        this.runSync();
      });
    }
  }

  /**
   * 主同步：获取远程文件列表，对比记录，仅下载变化的文件
   */
  private async runSync() {
    if (!this.checkConfig()) return;

    try {
      const syncer = this.createSyncer();
      const stats = await syncer.sync();

      if (stats.synced > 0) {
        new Notice(`日志同步完成：${stats.synced} 个文件更新，${stats.skipped} 个无变化`);
      } else if (stats.total > 0) {
        new Notice(`日志同步：全部 ${stats.total} 个文件均无变化`);
      } else {
        new Notice("日志同步：远程无日志文件");
      }
    } catch (err) {
      this.handleError(err);
    }
  }

  /**
   * 强制同步单天（忽略同步记录）
   */
  private async syncSingleDay(offset: number) {
    if (!this.checkConfig()) return;

    try {
      const syncer = this.createSyncer();
      const d = new Date();
      d.setDate(d.getDate() + offset);
      const date = syncer.formatDate(d);
      const result = await syncer.syncDate(date);

      if (result === "synced") {
        new Notice(`日志同步：${date} 已更新`);
      } else {
        new Notice(`日志同步：${date} 暂无日志`);
      }
    } catch (err) {
      this.handleError(err);
    }
  }

  private checkConfig(): boolean {
    if (!this.settings.vpsUrl || !this.settings.apiToken) {
      new Notice("日志同步：请先在设置中配置 VPS 地址和 Token");
      return false;
    }
    return true;
  }

  private createSyncer(): LogSyncer {
    return new LogSyncer(
      this.app,
      this.settings,
      this.syncRecords,
      async (records) => {
        this.syncRecords = records;
        await this.savePluginData();
      }
    );
  }

  private handleError(err: unknown) {
    console.error("VPS Log Sync error:", err);
    new Notice(
      `日志同步失败: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  async loadPluginData() {
    const data: Partial<PluginData> = (await this.loadData()) || {};

    if (data.settings) {
      this.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings);
    } else {
      this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
    }

    this.syncRecords = data.syncRecords || {};
  }

  async savePluginData() {
    await this.saveData({
      settings: this.settings,
      syncRecords: this.syncRecords,
    });
  }

  async saveSettings() {
    await this.savePluginData();
  }
}
