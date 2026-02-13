import { App, PluginSettingTab, Setting, requestUrl } from "obsidian";
import type VpsLogSyncPlugin from "./main";

export interface VpsLogSyncSettings {
  vpsUrl: string;
  apiToken: string;
  dailyNotePath: string;
  sectionHeading: string;
  autoSyncOnStartup: boolean;
}

export const DEFAULT_SETTINGS: VpsLogSyncSettings = {
  vpsUrl: "",
  apiToken: "",
  dailyNotePath: "0. 周期笔记/YYYY/Daily/MM/YYYY-MM-DD",
  sectionHeading: "## openclaw日志",
  autoSyncOnStartup: true,
};

export class VpsLogSyncSettingTab extends PluginSettingTab {
  plugin: VpsLogSyncPlugin;

  constructor(app: App, plugin: VpsLogSyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "VPS 日志同步设置" });

    new Setting(containerEl)
      .setName("VPS 地址")
      .setDesc("例如 https://your-vps.com 或 https://1.2.3.4")
      .addText((text) =>
        text
          .setPlaceholder("https://your-vps.com")
          .setValue(this.plugin.settings.vpsUrl)
          .onChange(async (value) => {
            this.plugin.settings.vpsUrl = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("API Token")
      .setDesc("Nginx 端配置的认证 Token")
      .addText((text) => {
        text
          .setPlaceholder("your-secret-token")
          .setValue(this.plugin.settings.apiToken)
          .onChange(async (value) => {
            this.plugin.settings.apiToken = value;
            await this.plugin.saveSettings();
          });
        text.inputEl.type = "password";
      });

    new Setting(containerEl)
      .setName("每日笔记路径模板")
      .setDesc("支持 YYYY（年）、MM（月）、DD（日）占位符\n示例: 0. 周期笔记/YYYY/Daily/MM/YYYY-MM-DD")
      .addText((text) =>
        text
          .setPlaceholder("0. 周期笔记/YYYY/Daily/MM/YYYY-MM-DD")
          .setValue(this.plugin.settings.dailyNotePath)
          .onChange(async (value) => {
            this.plugin.settings.dailyNotePath = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("日志标题")
      .setDesc("日志在每日笔记中的 section 标题")
      .addText((text) =>
        text
          .setPlaceholder("## openclaw日志")
          .setValue(this.plugin.settings.sectionHeading)
          .onChange(async (value) => {
            this.plugin.settings.sectionHeading = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("启动时自动同步")
      .setDesc("打开 Obsidian 时自动同步（仅下载新增或修改过的文件）")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoSyncOnStartup)
          .onChange(async (value) => {
            this.plugin.settings.autoSyncOnStartup = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("测试连接")
      .setDesc("测试与 VPS 的连接并获取文件列表")
      .addButton((btn) =>
        btn.setButtonText("测试").onClick(async () => {
          try {
            const baseUrl = this.plugin.settings.vpsUrl.replace(/\/+$/, "");
            const url = `${baseUrl}/logs/`;
            const resp = await requestUrl({
              url,
              method: "GET",
              headers: {
                Authorization: `Bearer ${this.plugin.settings.apiToken}`,
              },
            });
            const files = (resp.json as { name: string; type: string }[])
              .filter((f) => f.type === "file" && f.name.endsWith(".md"));
            btn.setButtonText(`成功 (${files.length} 个文件)`);
            btn.buttonEl.style.color = "var(--text-success)";
          } catch {
            btn.setButtonText("连接失败");
            btn.buttonEl.style.color = "var(--text-error)";
          }
          setTimeout(() => {
            btn.setButtonText("测试");
            btn.buttonEl.style.color = "";
          }, 3000);
        })
      );

    // 同步状态
    const recordCount = Object.keys(this.plugin.syncRecords).length;
    if (recordCount > 0) {
      const dates = Object.keys(this.plugin.syncRecords).sort();
      const latest = dates[dates.length - 1];
      const latestTime = this.plugin.syncRecords[latest].syncedAt;

      new Setting(containerEl)
        .setName("同步状态")
        .setDesc(
          `已同步 ${recordCount} 天，最近: ${latest} (${new Date(latestTime).toLocaleString()})`
        )
        .addButton((btn) =>
          btn.setButtonText("清除记录").onClick(async () => {
            this.plugin.syncRecords = {};
            await this.plugin.savePluginData();
            this.display();
          })
        );
    }
  }
}
