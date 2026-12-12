import { save } from "@tauri-apps/plugin-dialog";
import i18n from "i18next";
import { writeMarkdownFile } from "../tauri/api";
import { openStandaloneFiles } from "./openStandaloneFiles";
import { useWorkspace } from "../stores/workspace";

/** True when running inside the Tauri webview (false in a plain browser). */
const inTauri = "__TAURI_INTERNALS__" in window;

function withMdExtension(path: string): string {
  return /\.(md|markdown|mdown|mkd)$/i.test(path) ? path : `${path}.md`;
}

/**
 * 新建 Markdown 文件:弹系统保存对话框 → 落一个空文件 → 作为标签页打开。
 *
 * 为什么要先写盘而不是"未命名标签":OpenMD 的标签模型以绝对路径为身份
 * (文件监听、图片白名单、阅读位置记忆都按路径走),先有路径才能复用
 * 整套打开/保存链路。保存对话框本身已处理同名覆盖确认。
 *
 * 返回新文件路径;用户取消或浏览器预览环境返回 null。
 */
export async function newMarkdownFile(): Promise<string | null> {
  if (!inTauri) return null;
  const workspaceRoot = useWorkspace.getState().root;
  const defaultPath = workspaceRoot ? `${workspaceRoot}/untitled.md` : "untitled.md";
  let picked: string | null;
  try {
    picked = await save({
      title: i18n.t("stores.api.newFileDialogTitle"),
      defaultPath,
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
  } catch {
    return null;
  }
  if (!picked) return null;

  const path = withMdExtension(picked);
  await writeMarkdownFile(path, "");
  await openStandaloneFiles([path]);
  return path;
}
