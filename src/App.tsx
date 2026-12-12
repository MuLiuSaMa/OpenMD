import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Flex, Box, Button, HStack, IconButton, Menu, Portal, Text } from "@chakra-ui/react";
import { Check, ChevronDown, Minimize2, X } from "lucide-react";
import { TitleBar } from "./components/TitleBar";
import { TabBar } from "./components/TabBar";
import { Sidebar } from "./components/Sidebar";
import { MarkdownView } from "./components/MarkdownView";
import { EmptyState } from "./components/EmptyState";
import { StatusBar } from "./components/StatusBar";
import { WindowControls } from "./components/WindowControls";
import { UpdatePopup } from "./components/UpdatePopup";
import { AppBackground } from "./components/AppBackground";
import { CloseDialog } from "./components/CloseDialog";
import { UnsavedDialog } from "./components/UnsavedDialog";
import { HOME_TAB_ID, useTabs } from "./stores/tabs";
import { useSettings, type ViewMode } from "./stores/settings";
import { useSplit } from "./stores/split";
import { useWorkspace } from "./stores/workspace";
import { useUpdate } from "./stores/update";
import { useNotice } from "./stores/notice";
import { IS_STORE_BUILD } from "./lib/build-flags";
import { openStandaloneFiles } from "./lib/openStandaloneFiles";
import { newMarkdownFile } from "./lib/newFile";
import { useWindowWidth } from "./lib/useWindowWidth";
import { viewInAnimation } from "./theme/theme";
import {
  getOpenRequests,
  isDirectory,
  logAssoc,
  MARKDOWN_EXTENSIONS,
  onFileChanged,
  onOpenRequest,
  onWorkspaceChanged,
  openFileDialog,
  openFolderDialog,
} from "./tauri/api";

/** True when running inside the Tauri webview (false in a plain browser). */
const inTauri = "__TAURI_INTERNALS__" in window;

function isMarkdownPath(p: string): boolean {
  const ext = p.split(".").pop()?.toLowerCase() ?? "";
  return MARKDOWN_EXTENSIONS.includes(ext);
}

interface TabSelectOption {
  value: string;
  label: string;
}

/** 自定义风格下拉选择器，替代原生 <select> 以保持桌面端主题与圆角弹窗一致性。 */
function TabSelect({
  value,
  options,
  onChange,
  ariaLabel,
  flexFill = false,
}: {
  value: string;
  options: TabSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  flexFill?: boolean;
}) {
  const current = options.find((o) => o.value === value) ?? options[0];
  return (
    <Menu.Root positioning={{ placement: "bottom-start" }}>
      <Menu.Trigger asChild>
        <Button
          aria-label={ariaLabel}
          size="2xs"
          variant="ghost"
          px={2}
          h="22px"
          gap={1}
          flex={flexFill ? 1 : undefined}
          minW={0}
          maxW={flexFill ? "100%" : "220px"}
          justifyContent="space-between"
          fontWeight="normal"
          color="fg"
        >
          <Text truncate fontSize="xs">
            {current?.label ?? ""}
          </Text>
          <ChevronDown size={12} opacity={0.6} style={{ flexShrink: 0 }} />
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner zIndex={1000}>
          <Menu.Content
            minW="180px"
            maxW="320px"
            maxH="260px"
            overflowY="auto"
            bg="bg"
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="10px"
            boxShadow="md"
            p={1}
          >
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <Menu.Item
                  key={opt.value}
                  value={opt.value}
                  display="flex"
                  alignItems="center"
                  justifyContent="space-between"
                  gap={2}
                  fontSize="xs"
                  px={2}
                  py={1.5}
                  borderRadius="6px"
                  cursor="pointer"
                  bg={active ? "bg.subtle" : "transparent"}
                  fontWeight={active ? "medium" : "normal"}
                  onClick={() => onChange(opt.value)}
                >
                  <Text truncate>{opt.label}</Text>
                  {active && <Check size={12} style={{ flexShrink: 0 }} />}
                </Menu.Item>
              );
            })}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

export default function App() {
  const { t } = useTranslation();
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const refreshPath = useTabs((s) => s.refreshPath);
  const { tocOpen, setTocOpen, backgroundImage, zenMode, setZenMode } = useSettings();
  const { splitOpen, splitTabId, setSplitOpen, setSplitTabId } = useSplit();
  const [leftViewMode, setLeftViewMode] = useState<ViewMode>(() => useSettings.getState().viewMode);
  const [rightViewMode, setRightViewMode] = useState<ViewMode>("preview");
  const [leftSplitTabId, setLeftSplitTabId] = useState<string | null>(null);
  const windowWidth = useWindowWidth();
  const isNarrow = windowWidth < 860;
  const [openError, setOpenError] = useState<string | null>(null);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  // 托盘"检查更新"的结果提示(已是最新/失败);发现新版本时直接弹更新弹窗。
  // 提示条状态放在 store 里,链接打开失败等场景也能复用同一条横幅。
  const notice = useNotice((s) => s.text);
  const showNotice = useNotice((s) => s.show);

  // 窗口从宽切到窄时自动收起侧栏，避免侧栏常驻挤压正文。
  const prevNarrowRef = useRef(isNarrow);
  useEffect(() => {
    const wasNarrow = prevNarrowRef.current;
    prevNarrowRef.current = isNarrow;
    if (!wasNarrow && isNarrow && useSettings.getState().tocOpen) {
      setTocOpen(false);
    }
  }, [isNarrow, setTocOpen]);

  // 沉浸阅读模式:Esc 退出(与 F11 全屏互不干扰)。
  // 启动时强制退出:这是会话内的一次性观感状态,不该被上次退出时的值带进新会话,
  // 否则下次打开会看不到顶栏和标签栏。
  useEffect(() => {
    if (useSettings.getState().zenMode) setZenMode(false);
  }, [setZenMode]);
  useEffect(() => {
    if (!zenMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setZenMode(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zenMode, setZenMode]);

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0];
  const docTabs = tabs.filter((t) => t.path !== null);
  const leftTab = docTabs.find((t) => t.id === leftSplitTabId) ?? activeTab;
  const rightTab =
    docTabs.find((t) => t.id === splitTabId) ??
    docTabs.find((t) => t.id !== leftTab?.id) ??
    leftTab;

  // 启动自动检查更新(GitCode release,带令牌认证);发现新版本时右下角弹更新弹窗。
  // 商店版(MSIX)更新由商店接管,不做任何应用内更新。
  useEffect(() => {
    if (!inTauri || IS_STORE_BUILD) return;
    const timer = window.setTimeout(() => {
      void useUpdate.getState().check();
    }, 1500);
    // 下载进度事件 → store
    const unlisten = listen<{ progress: number }>("update-download-progress", (e) => {
      useUpdate.getState().setProgress(e.payload.progress);
    });
    return () => {
      window.clearTimeout(timer);
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  // 托盘事件:关闭询问(点 X 被 Rust 拦截)与"检查更新"菜单项。
  useEffect(() => {
    if (!inTauri) return;
    const unlistenClose = listen("close-requested", () => {
      const action = useSettings.getState().closeAction;
      if (action === "tray") {
        void invoke("hide_to_tray").catch(() => {});
      } else if (action === "exit") {
        void invoke("quit_app").catch(() => {});
      } else {
        setCloseDialogOpen(true);
      }
    });
    const unlistenTrayCheck = listen("tray-check-update", () => {
      // 商店版托盘菜单不含此项;双保险避免商店外更新入口。
      if (IS_STORE_BUILD) return;
      void useUpdate.getState().check().then((result) => {
        if (result === "latest") showNotice(t("shell.upToDate"));
        else if (result === "error") showNotice(t("shell.updateCheckFailed"));
        // available 时更新弹窗自动弹出,无需额外提示
      });
    });
    return () => {
      unlistenClose.then((fn) => fn()).catch(() => {});
      unlistenTrayCheck.then((fn) => fn()).catch(() => {});
    };
  }, []);

  // 启动固定停留在首页(不自动恢复上次会话);只处理系统"打开方式"、
  // 双击 .md、文件夹右键菜单等外部打开请求。纯浏览器环境(开发预览)不处理。
  //
  // 可靠性设计(issue #11):事件通道只当"有新请求"的提示,从不携带数据。
  // 真正的数据永远从 Rust 侧的缓冲里 drain 出来 —— 顺序是
  //   ① 注册监听 → ② 立即 drain → ③ 每 3s 兜底 drain
  // 监听注册之前到达的请求留在缓冲区,② 会带走;运行期到达的由事件触发 ②;
  // 即使事件被 Tauri 静默丢弃(没有 JS 监听器时 emit 仍返回 Ok),③ 也能补上。
  // drain 后缓冲区清空,不会像旧实现那样只排空一次、后续路径永久滞留。
  // startupReady:首次 drain 完成前不渲染首页,避免闪一下首页。
  const [startupReady, setStartupReady] = useState(!inTauri);
  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let timer = 0;
    let draining = false;

    const drain = async () => {
      if (draining || disposed) return;
      draining = true;
      try {
        const req = await getOpenRequests();
        if (disposed) return;
        if (req.folders.length > 0) {
          void logAssoc(`drained folders: ${req.folders.join(", ")}`);
          // 文件夹 → 工作区;有文档就顺势打开第一篇(与“打开文件夹”一致)。
          for (const folder of req.folders) {
            const { firstDoc } = await useWorkspace.getState().openFolder(folder);
            // 右键“用 OpenMD 打开”要的是“直接看到这个文件夹”:侧栏切到文件树并展开,
            // 有文档就顺势打开第一篇,否则用户会以为没加载成功。
            const settings = useSettings.getState();
            settings.setSidebarTab("files");
            if (!settings.tocOpen) settings.setTocOpen(true);
            if (firstDoc) await useTabs.getState().openPath(firstDoc);
          }
        }
        if (req.files.length > 0) {
          void logAssoc(`drained files: ${req.files.join(", ")}`);
          await openStandaloneFiles(req.files);
        }
      } catch (e) {
        void logAssoc(`drain open requests FAILED: ${e}`);
      } finally {
        draining = false;
      }
    };

    (async () => {
      unlisten = await onOpenRequest(() => void drain());
      // 监听就绪之后再排空:注册前到达的请求一定在缓冲区里。
      await drain();
      if (!disposed) setStartupReady(true);
      timer = window.setInterval(() => void drain(), 3000);
    })();

    return () => {
      disposed = true;
      window.clearInterval(timer);
      unlisten?.();
    };
  }, []);

  // OS file watchers → refresh the tab that owns the file. Per-path 100ms
  // coalescing (editors fire several events per save) plus a suppression
  // window after our own save — the tab already holds that content.
  useEffect(() => {
    if (!inTauri) return;
    const pending = new Map<string, number>();
    const OWN_SAVE_SUPPRESSION_MS = 1500;
    const COALESCE_MS = 100;
    const unlistenFileChanged = onFileChanged(({ path }) => {
      const prev = pending.get(path);
      if (prev) window.clearTimeout(prev);
      pending.set(
        path,
        window.setTimeout(() => {
          pending.delete(path);
          const tab = useTabs.getState().tabs.find((t) => t.path === path);
          if (tab?.lastSavedAt && Date.now() - tab.lastSavedAt < OWN_SAVE_SUPPRESSION_MS) return;
          void refreshPath(path);
        }, COALESCE_MS),
      );
    });
    // 工作区目录树的外部变更(store 内部有拖尾合并,重拉展开目录)
    const unlistenWorkspace = onWorkspaceChanged(({ path }) => {
      useWorkspace.getState().refresh(path);
    });
    return () => {
      unlistenFileChanged.then((fn) => fn());
      unlistenWorkspace.then((fn) => fn());
    };
  }, [refreshPath]);

  // 全局禁用 WebView2 默认右键菜单;内容区的自定义菜单在 MarkdownView 里,
  // 内容区之外右键静默无菜单。
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Drag & drop onto the window: .md files open as tabs, folders open as
  // the workspace tree.
  useEffect(() => {
    if (!inTauri) return;
    const promise = getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop") {
          const markdownPaths: string[] = [];
          for (const p of event.payload.paths) {
            if (isMarkdownPath(p)) {
              markdownPaths.push(p);
              continue;
            }
            void isDirectory(p)
              .then((isDir) => {
                if (isDir) void useWorkspace.getState().openFolder(p);
              })
              .catch(() => {});
          }
          if (markdownPaths.length > 0) void openStandaloneFiles(markdownPaths);
        }
      })
      .catch((e) => {
        console.error("drag-drop init failed:", e);
        return () => {};
      });
    return () => {
      promise.then((fn) => fn());
    };
  }, []);

  // Window title follows the active tab.
  useEffect(() => {
    if (!inTauri) return;
    const name = activeTab?.path ? activeTab.name : "OpenMD";
    getCurrentWindow()
      .setTitle(name === "OpenMD" ? "OpenMD" : `${name} - OpenMD`)
      .catch(() => {});
  }, [activeTab]);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl) return;
      const state = useTabs.getState();
      const key = e.key.toLowerCase();

      if (key === "n") {
        // Ctrl+N:新建 Markdown 文件(系统保存对话框决定落盘位置)
        e.preventDefault();
        void newMarkdownFile().catch((err) => setOpenError(String(err)));
      } else if (key === "o") {
        e.preventDefault();
        if (e.shiftKey) {
          // Ctrl+Shift+O:选择文件夹打开为工作区
          openFolderDialog()
            .then((p) => {
              if (p) void useWorkspace.getState().openFolder(p);
            })
            .catch((err) => setOpenError(String(err)));
        } else {
          openFileDialog()
            .then((paths) => {
              void openStandaloneFiles(paths ?? []);
            })
            .catch((err) => setOpenError(String(err)));
        }
      } else if (key === "w") {
        if (state.activeId !== HOME_TAB_ID) {
          e.preventDefault();
          void state.requestCloseTab(state.activeId);
        }
      } else if (key === "s") {
        e.preventDefault();
        void state.saveTab(state.activeId);
      } else if (key === "tab") {
        e.preventDefault();
        const idx = state.tabs.findIndex((t) => t.id === state.activeId);
        const next = e.shiftKey
          ? state.tabs[(idx - 1 + state.tabs.length) % state.tabs.length]
          : state.tabs[(idx + 1) % state.tabs.length];
        if (next) state.setActive(next.id);
      } else if (key === "b") {
        e.preventDefault();
        useSettings.getState().toggleToc();
      } else if (key === "e" && e.shiftKey) {
        // Ctrl+Shift+E:只读 / 编辑切换
        e.preventDefault();
        useSettings.getState().toggleReadOnly();
      } else if (key === "f" && e.shiftKey) {
        // Ctrl+Shift+F:沉浸阅读模式开关
        e.preventDefault();
        useSettings.getState().setZenMode(!useSettings.getState().zenMode);
      } else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        const { fontSize, setFontSize } = useSettings.getState();
        setFontSize(fontSize + 1);
      } else if (e.key === "-") {
        e.preventDefault();
        const { fontSize, setFontSize } = useSettings.getState();
        setFontSize(fontSize - 1);
      } else if (e.key === "0") {
        e.preventDefault();
        useSettings.getState().setFontSize(17);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const showSidebar = tocOpen && activeTab?.path !== null && activeTab !== undefined;
  // 首页(无文档打开)整页留白,只显示居中文字 Logo。
  const isHome = !activeTab?.path;
  // 启动排水未完成前只渲染空白底色(正在打开关联文件),避免首页闪现。

  return (
    <Flex
      direction="column"
      h="100vh"
      className="app-shell"
      // 有自定义背景图时让出底色,露出底层的模糊图片;无背景时保持原来的画布色。
      bg={backgroundImage ? "transparent" : "bg.canvas"}
      color="fg"
    >
      <AppBackground />
      {!startupReady ? (
        <Box flex={1} bg="bg" />
      ) : isHome ? (
        <EmptyState />
      ) : (
        <Flex direction="column" flex={1} minH={0} {...viewInAnimation}>
          {!zenMode && <TitleBar onOpenError={setOpenError} />}
          {!zenMode && <TabBar />}
          <Flex flex={1} minH={0} position="relative">
            {!zenMode && activeTab && (
              <Sidebar
                open={showSidebar}
                overlay={isNarrow}
                onClose={() => setTocOpen(false)}
              />
            )}
            {activeTab && !splitOpen && <MarkdownView key={activeTab.id} tab={activeTab} />}
            {activeTab && splitOpen && leftTab && rightTab && (
              <Flex
                flex={1}
                minW={0}
                minH={0}
                direction={windowWidth < 600 ? "column" : "row"}
              >
                <Flex direction="column" flex={1} minW={0} minH={0}>
                  <HStack
                    h="30px"
                    px={2}
                    gap={1.5}
                    flexShrink={0}
                    borderBottomWidth="1px"
                    borderColor="border.subtle"
                    bg="bg.subtle"
                    fontSize="xs"
                  >
                    <TabSelect
                      ariaLabel="左侧分屏文档"
                      flexFill
                      value={leftTab.id}
                      options={docTabs.map((dt) => ({ value: dt.id, label: dt.name }))}
                      onChange={(id) => setLeftSplitTabId(id)}
                    />
                  </HStack>
                  <MarkdownView
                    key={`split-left-${leftTab.id}`}
                    tab={leftTab}
                    hideViewToggle
                    viewModeOverride={leftViewMode}
                    onViewModeChange={setLeftViewMode}
                  />
                </Flex>
                <Box
                  w={windowWidth < 600 ? "100%" : "1px"}
                  h={windowWidth < 600 ? "1px" : "100%"}
                  bg="border.subtle"
                  flexShrink={0}
                />
                <Flex direction="column" flex={1} minW={0} minH={0}>
                  <HStack
                    h="30px"
                    px={2}
                    gap={1.5}
                    flexShrink={0}
                    borderBottomWidth="1px"
                    borderColor="border.subtle"
                    bg="bg.subtle"
                    fontSize="xs"
                  >
                    <TabSelect
                      ariaLabel="右侧分屏文档"
                      flexFill
                      value={rightTab.id}
                      options={docTabs.map((dt) => ({ value: dt.id, label: dt.name }))}
                      onChange={(id) => setSplitTabId(id)}
                    />
                    <Button
                      size="2xs"
                      variant="ghost"
                      px={1}
                      title="关闭分屏"
                      onClick={() => setSplitOpen(false)}
                    >
                      <X size={12} />
                    </Button>
                  </HStack>
                  <MarkdownView
                    key={`split-right-${rightTab.id}`}
                    tab={rightTab}
                    hideViewToggle
                    viewModeOverride={
                      rightTab.id === leftTab.id && rightViewMode === leftViewMode
                        ? leftViewMode === "preview"
                          ? "code"
                          : "preview"
                        : rightViewMode
                    }
                    onViewModeChange={setRightViewMode}
                  />
                </Flex>
              </Flex>
            )}
          </Flex>
          <StatusBar />
        </Flex>
      )}
      {/* 沉浸阅读:顶栏隐藏后保留一条透明拖拽区 + 退出/窗口按钮,避免用户失去窗口控制。
          平时完全透明,鼠标移入才显形,不干扰阅读。 */}
      {zenMode && startupReady && !isHome && (
        <Flex
          position="fixed"
          top={0}
          left={0}
          right={0}
          h="34px"
          zIndex={90}
          align="center"
          justify="flex-end"
          px={2}
          gap={1}
          data-tauri-drag-region=""
          css={{
            "&:hover": { bg: "bg.panel", boxShadow: "sm" },
            transition: "background 0.15s",
          }}
        >
          <IconButton
            aria-label={t("shell.exitZenMode")}
            title={t("shell.exitZenModeTitle")}
            variant="ghost"
            size="xs"
            onClick={() => setZenMode(false)}
          >
            <Minimize2 size={14} />
          </IconButton>
          <WindowControls />
        </Flex>
      )}
      {notice && (
        <Flex
          position="fixed"
          bottom="36px"
          left="50%"
          transform="translateX(-50%)"
          bg="fg"
          color="bg"
          px={4}
          py={2}
          borderRadius="md"
          fontSize="xs"
          boxShadow="lg"
          zIndex={100}
        >
          {notice}
        </Flex>
      )}
      {openError && (
        <Flex
          position="fixed"
          bottom="36px"
          left="50%"
          transform="translateX(-50%)"
          bg="red.500"
          color="white"
          px={4}
          py={2}
          borderRadius="md"
          fontSize="xs"
          cursor="pointer"
          onClick={() => setOpenError(null)}
          boxShadow="lg"
          zIndex={100}
        >
          {t("shell.openErrorClickToDismiss", { error: openError })}
        </Flex>
      )}
      <UpdatePopup />
      <CloseDialog open={closeDialogOpen} onClose={() => setCloseDialogOpen(false)} />
      <UnsavedDialog />
    </Flex>
  );
}
