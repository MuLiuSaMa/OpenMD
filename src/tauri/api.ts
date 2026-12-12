import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import i18n from "i18next";

export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd"];

export async function readMarkdownFile(path: string): Promise<string> {
  return invoke("read_markdown_file", { path });
}

/** Persist edited markdown content back to the file (edit mode's save). */
export async function writeMarkdownFile(path: string, content: string): Promise<void> {
  return invoke("write_markdown_file", { path, content });
}

export async function resolvePath(path: string): Promise<string> {
  return invoke("resolve_path", { path });
}

export async function pathExists(path: string): Promise<boolean> {
  return invoke("path_exists", { path });
}

/** Allow the webview to fetch these images via the asset protocol. */
export async function allowAssets(documentPath: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  return invoke("allow_assets", { documentPath, paths });
}

/**
 * 把文档里的本地链接交给系统打开:目录用资源管理器进入,文件用默认程序打开。
 * 目标必须落在文档所在目录树内,否则 reject(错误信息可直接展示给用户)。
 */
export async function openInSystem(documentPath: string, target: string): Promise<void> {
  return invoke("open_in_system", { documentPath, target });
}

export interface ImportedImage {
  /** Absolute path of the image on disk (for the asset protocol). */
  abs: string;
  /** Markdown-relative path from the document's directory, `/`-separated. */
  rel: string;
}

/**
 * Bring a picked image beside the document and return the path to reference it
 * by. An image already inside the document's directory is referenced in place;
 * anything else is copied into a `docs/` folder created next to the document.
 */
export async function importImage(
  documentPath: string,
  sourcePath: string,
): Promise<ImportedImage> {
  return invoke("import_image", { documentPath, sourcePath });
}

export async function watchFile(path: string): Promise<void> {
  return invoke("watch_file", { path });
}

export async function unwatchFile(path: string): Promise<void> {
  return invoke("unwatch_file", { path });
}

export interface FileChangedPayload {
  path: string;
}

export function onFileChanged(handler: (payload: FileChangedPayload) => void) {
  // 浏览器预览环境没有事件系统,降级为空监听。
  return listen<FileChangedPayload>("file-changed", (event) => handler(event.payload)).catch(
    () => () => {},
  );
}

/**
 * 打开请求的“有无”提示事件。payload 故意为空:events 在没有 JS 监听器时
 * 会被静默丢弃,所以真正的数据永远由 [`getOpenRequests`] 主动拉取。
 */
export function onOpenRequest(handler: () => void) {
  return listen("open-request", () => handler()).catch(() => () => {});
}

/** 一次被排空的打开请求:Markdown 文件 → 标签页,文件夹 → 工作区。 */
export interface OpenRequest {
  files: string[];
  folders: string[];
}

/**
 * 排空 Rust 侧缓冲的打开请求(启动参数、双击 .md、文件夹右键菜单)。
 * 幂等且可重复调用:缓冲为空时返回空数组,不会重复打开同一请求。
 */
export async function getOpenRequests(): Promise<OpenRequest> {
  const result = await invoke<Partial<OpenRequest>>("get_open_requests");
  return { files: result?.files ?? [], folders: result?.folders ?? [] };
}

/** Native open-file dialog. Returns absolute paths, or null on cancel. */
export async function openFileDialog(): Promise<string[] | null> {
  return open({
    multiple: true,
    title: i18n.t("stores.api.openFileDialogTitle"),
    filters: [{ name: "Markdown", extensions: MARKDOWN_EXTENSIONS }],
  });
}

/** Native folder picker for the workspace sidebar. Returns one absolute path. */
export async function openFolderDialog(): Promise<string | null> {
  const picked = await open({
    directory: true,
    multiple: false,
    title: i18n.t("stores.api.openFolderDialogTitle"),
  });
  if (Array.isArray(picked)) return picked[0] ?? null;
  return picked;
}

// ---- 文件夹工作区 ----

export interface WorkspaceEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

/** List one level of the workspace tree (dirs + readable docs, junk skipped). */
export async function listWorkspaceDir(path: string): Promise<WorkspaceEntry[]> {
  return invoke("list_workspace_dir", { path });
}

/** What a whole workspace holds, for the home screen's file browser. */
export interface WorkspaceFiles {
  /** Total readable text documents found under the root (bounded scan). */
  count: number;
  /** Bounded sample of those absolute paths. */
  files: string[];
}

/**
 * Every readable text document under `path`, recursively (bounded depth/count).
 * Optional by design: an app build that predates this command rejects the
 * invoke, and callers must degrade to "count unknown" rather than fail.
 */
export async function listWorkspaceFiles(path: string): Promise<WorkspaceFiles> {
  return invoke("list_workspace_files", { path });
}

export interface WikiResolution {
  path: string | null;
  content: string | null;
  section: string | null;
  matched_by: string;
}

/** Resolve `[[target]]` / `![[target]]` against the workspace root. */
export async function resolveWikiTarget(
  root: string,
  fromPath: string,
  target: string,
): Promise<WikiResolution> {
  return invoke("resolve_wiki_target", { root, fromPath, target });
}

/** Whether a dropped path is a folder (→ open as workspace). */
export async function isDirectory(path: string): Promise<boolean> {
  return invoke("is_directory", { path });
}

export async function watchWorkspace(path: string): Promise<void> {
  return invoke("watch_workspace", { path });
}

export async function unwatchWorkspace(path: string): Promise<void> {
  return invoke("unwatch_workspace", { path });
}

export interface WorkspaceChangedPayload {
  root: string;
  path: string;
}

export function onWorkspaceChanged(handler: (payload: WorkspaceChangedPayload) => void) {
  return listen<WorkspaceChangedPayload>("workspace-changed", (event) =>
    handler(event.payload),
  ).catch(() => () => {});
}

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"];

/** Native single-image picker for the editor's insert/replace actions. */
export async function openImageDialog(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    title: i18n.t("stores.api.selectImageDialogTitle"),
    filters: [{ name: i18n.t("stores.api.imageFilterName"), extensions: IMAGE_EXTENSIONS }],
  });
  if (Array.isArray(picked)) return picked[0] ?? null;
  return picked;
}

// ---- 用其他程序打开(扫描系统里能打开 Markdown 的程序) ----

export interface EditorApp {
  /** 显示名(FriendlyAppName / FriendlyTypeName,兑底 exe 文件名)。 */
  name: string;
  /** 解析出的真实 exe 路径。 */
  exe: string;
  /** exe 图标的 PNG data URL;提取失败为 null(前端回退通用图标)。 */
  icon: string | null;
  /** 系统关联了 .md(或用户最近用它打开过),菜单里排在前面。 */
  recommended: boolean;
}

/** 扫描系统里能打开 Markdown 的程序(.md 关联 + 全部已注册应用)。 */
export async function detectEditors(): Promise<EditorApp[]> {
  return invoke("detect_editors");
}

/** 用选中的程序打开文件。 */
export async function openFileWith(exe: string, path: string): Promise<void> {
  return invoke("open_file_with", { exe, path });
}

// ---- 运行时文件关联(.md 等扩展名 → OpenMD,HKCU 注册表) ----

export async function isMdAssociated(): Promise<boolean> {
  return invoke("is_md_associated");
}

/** 资源管理器文件夹右键菜单是否已注册(仅 Windows)。 */
export async function isContextMenuRegistered(): Promise<boolean> {
  return invoke("is_context_menu_registered");
}

export async function registerContextMenu(): Promise<void> {
  return invoke("register_context_menu");
}

export async function unregisterContextMenu(): Promise<void> {
  return invoke("unregister_context_menu");
}

export async function registerMdAssociation(): Promise<void> {
  return invoke("register_md_association");
}

export async function unregisterMdAssociation(): Promise<void> {
  return invoke("unregister_md_association");
}

/** 诊断日志(排查双击 .md 打不开) */
export async function logAssoc(message: string): Promise<void> {
  return invoke("log_assoc", { message });
}

// ---- QQ 群列表(设置页,数据来自 gitee) ----

export interface QqGroup {
  name: string;
  number: string;
  /** 加群链接(qm.qq.com),为空时点击退化为复制群号 */
  link: string;
  /** 群图标 URL(gitee raw),为空时显示默认 QQ 图标 */
  icon?: string;
}

export interface QqGroupsData {
  update_time: string;
  groups: QqGroup[];
}

export async function getQqGroups(): Promise<QqGroupsData> {
  return invoke("get_qq_groups");
}

/** 后端下载群图标到缓存,返回本地路径(配合 convertFileSrc 显示) */
export async function getQqGroupIcon(url: string): Promise<string> {
  return invoke("get_qq_group_icon", { url });
}
