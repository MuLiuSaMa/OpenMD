import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  Box,
  Button,
  Flex,
  HStack,
  SegmentGroup,
  Switch,
  Text,
  VStack,
} from "@chakra-ui/react";
import {
  Bold,
  Code,
  Code2,
  ClipboardPaste,
  Copy,
  Eye,
  ExternalLink,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Quote,
  Table,
  Play,
  Redo2,
  RemoveFormatting,
  Replace,
  Scissors,
  Sigma,
  Strikethrough,
  Subscript,
  Superscript,
  Underline,
  Undo2,
} from "lucide-react";
import katex from "katex";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { useTheme } from "next-themes";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  dirnameOf,
  frontmatterLineOffset,
  renderFull,
  resolveLocalPath,
} from "../renderer/pipeline";
import { articleToMarkdown } from "../renderer/backconvert";
import { renderRichBlocks } from "../renderer/richBlocks";
import { applyLinePatches, collectPatches, patchFromBlock, shiftForLine } from "../renderer/previewEdit";
import {
  syncActiveSyntaxMarkers,
  tryBlockInputRule,
  tryInlineInputRule,
} from "../renderer/liveWysiwyg";
import {
  copyImage,
  isLocalImageSrc,
  readClipboardText,
  selectionText,
} from "../renderer/clipboard";
import hljs from "../renderer/hljs";
import { extractToc, isObserverPaused, useToc } from "../stores/toc";
import {
  allowAssets,
  importImage,
  openImageDialog,
  openInSystem,
  resolveWikiTarget,
} from "../tauri/api";
import { useTabs, type Tab } from "../stores/tabs";
import { useReadingPosition } from "../stores/readingPosition";
import { useSettings, type ViewMode } from "../stores/settings";
import { useNotice } from "../stores/notice";
import { useWorkspace } from "../stores/workspace";
import { withViewTransition } from "../utils/viewTransition";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { EmptyState } from "./EmptyState";
import { PresentationMode } from "./PresentationMode";
import { FloatingScrollbar } from "./FloatingScrollbar";

const MD_EXTENSIONS = /\.(md|markdown|mdown|mkd)$/i;

/** 右键菜单里的一行按钮组(大小/字号/布局),替代一长串菜单项。 */
function MenuRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Flex
      px={3}
      h="32px"
      alignItems="center"
      gap={1}
      fontSize="xs"
      color="fg.muted"
      userSelect="none"
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <Box as="span" flexShrink={0} w="32px">
        {label}
      </Box>
      {children}
    </Flex>
  );
}

function MenuOpt({
  active,
  children,
  onClick,
}: {
  active?: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Box
      as="button"
      px={1.5}
      h="22px"
      fontSize="2xs"
      borderRadius="5px"
      borderWidth="1px"
      borderColor={active ? "fg" : "transparent"}
      bg={active ? "bg.subtle" : "transparent"}
      color={active ? "fg" : "fg.muted"}
      flexShrink={0}
      // 不转移焦点、不清正文选区(字号/布局依赖选区)。
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </Box>
  );
}

/** 右键菜单里的步进器行:- 数字单位 +(回车/失焦应用,± 与箭头即时生效)。 */
function MenuStepper({
  label,
  unit,
  value,
  step = 16,
  min = 16,
  max = 10000,
  onApply,
}: {
  label: string;
  unit: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  onApply: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const lastAppliedRef = useRef<number | null>(null);
  const applyValue = (n: number) => {
    const clamped = Math.min(Math.max(n, min), max);
    if (lastAppliedRef.current === clamped) return;
    lastAppliedRef.current = clamped;
    onApply(clamped);
  };
  const commit = () => {
    const n = Number.parseInt(text, 10);
    if (Number.isFinite(n)) applyValue(n);
  };
  const stepFn = (d: number) => {
    const n = Math.max(min, Math.min(max, (Number.parseInt(text, 10) || value) + d));
    setText(String(n));
    applyValue(n);
  };
  return (
    <MenuRow label={label}>
      <MenuOpt onClick={() => stepFn(-step)}>−</MenuOpt>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
        // 原生上下箭头(mouseup)与键盘上下键(keyup):步进完成后应用当前值。
        onMouseUp={() => commit()}
        onKeyUp={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") commit();
        }}
        onBlur={() => commit()}
        style={{
          width: 60,
          height: 22,
          padding: "0 6px",
          fontSize: 12,
          background: "transparent",
          border: "1px solid rgba(127,127,127,0.4)",
          borderRadius: 5,
          color: "inherit",
          outline: "none",
        }}
      />
      <Box as="span" flexShrink={0}>
        {unit}
      </Box>
      <MenuOpt onClick={() => stepFn(step)}>+</MenuOpt>
    </MenuRow>
  );
}

/** True for hrefs that are real URLs (browser/mail/etc.), not filesystem paths. */
function isUrlHref(href: string): boolean {
  return (/^(?!file:)[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//"));
}

/**
 * `file:///F:/a/b` → `F:\a\b`(UNC 用 `\\host\share\...`);非 file 协议返回 null。
 *
 * 渲染层会把盘符绝对路径改写成 `file://` URL,否则 DOMPurify 会把 `F:` 当成
 * 未知协议把 href 删掉。到了点击这一层再换回本地路径,交给后端校验。
 */
function fileUrlToPath(href: string): string | null {
  if (!/^file:/i.test(href)) return null;
  try {
    const url = new URL(href);
    const path = decodeURIComponent(url.pathname);
    // /F:/a → F:/a(Windows 的 pathname 前面多一个斜杠)
    const trimmed = /^\/[a-zA-Z]:/.test(path) ? path.slice(1) : path;
    if (/^[a-zA-Z]:/.test(trimmed)) return trimmed.replace(/\//g, "\\");
    if (url.host) return `\\\\${url.host}${trimmed.replace(/\//g, "\\")}`;
    return trimmed;
  } catch {
    return null;
  }
}

/** 代码视图目录用的源码标题(ATX 形式,跳过围栏代码块内的假标题)。 */
/** 选区浮动栏「转换为」菜单支持的块类型。 */
type BlockKind =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "quote"
  | "ul"
  | "ol"
  | "task"
  | "code"
  | "math"
  | "table"
  | "hr";

/** 选区面板里的图标按钮(统一尺寸,便于排成网格)。 */
function BarBtn({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="2xs"
      variant="ghost"
      px={1}
      minW="26px"
      h="26px"
      flexShrink={0}
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** 选区面板里的纯文字按钮(H1–H6)。 */
function BarTextBtn({ label, title, onClick }: { label: string; title: string; onClick: () => void }) {
  return (
    <Button
      size="2xs"
      variant="ghost"
      px={1.5}
      minW="30px"
      h="26px"
      flexShrink={0}
      fontSize="xs"
      fontWeight="medium"
      title={title}
      aria-label={title}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

interface SourceHeading {
  line: number;
  text: string;
  level: number;
}

function extractHeadingsFromSource(content: string): SourceHeading[] {
  const out: SourceHeading[] = [];
  let fence: string | null = null;
  content.split("\n").forEach((raw, line) => {
    const fenceMatch = raw.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const m = raw.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m) {
      out.push({ line, text: m[2].replace(/\s+#+\s*$/, "").trim(), level: m[1].length });
    }
  });
  return out;
}

/** hljs 输出的高亮 HTML 按行切分:遇到换行先补全闭合标签,下一行重新打开,
 *  保证每一行都是自包含的合法 HTML(便于按行包裹 span 注入锚点)。 */
function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  const openTags: string[] = [];
  let cur = "";
  let i = 0;
  while (i < html.length) {
    const ch = html[i];
    if (ch === "<") {
      const close = html.indexOf(">", i);
      if (close === -1) {
        cur += html.slice(i);
        break;
      }
      const tag = html.slice(i, close + 1);
      if (/^<span[^>]*>$/.test(tag)) openTags.push(tag);
      else if (tag === "</span>") openTags.pop();
      cur += tag;
      i = close + 1;
      continue;
    }
    if (ch === "\n") {
      lines.push(cur + "</span>".repeat(openTags.length));
      cur = openTags.join("");
      i += 1;
      continue;
    }
    const next = html.slice(i).search(/[<\n]/);
    if (next === -1) {
      cur += html.slice(i);
      break;
    }
    cur += html.slice(i, i + next);
    i += next;
  }
  lines.push(cur + "</span>".repeat(openTags.length));
  return lines;
}

export function MarkdownView({
  tab,
  viewModeOverride,
  onViewModeChange,
  hideViewToggle = false,
}: {
  tab: Tab;
  viewModeOverride?: ViewMode;
  onViewModeChange?: (mode: ViewMode) => void;
  /** 分屏时隐藏右上角的「预览/代码」悬浮切换框。 */
  hideViewToggle?: boolean;
}) {
  const { t } = useTranslation();
  const {
    fontSize,
    contentPadding,
    viewMode: globalViewMode,
    setViewMode: setGlobalViewMode,
    readOnly,
    setReadOnly,
    zenMode,
  } = useSettings();
  const viewMode = viewModeOverride ?? globalViewMode;
  const setViewMode = onViewModeChange ?? setGlobalViewMode;
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme !== "light";
  const { setEntries, setActive } = useToc();
  const setScrollInStore = useTabs((s) => s.setScroll);
  const updateDraft = useTabs((s) => s.updateDraft);

  const editing = tab.path !== null;
  /** 正文是否真的可编辑:文档标签 + 非只读。只读时退回纯阅读行为。 */
  const editable = editing && !readOnly;
  const [presenting, setPresenting] = useState(false);

  const baseDir = tab.path ? dirnameOf(tab.path) : undefined;

  /**
   * 统一的链接动作:外部 URL 交系统浏览器;本地目标(相对路径、`file://`、
   * 盘符绝对路径)交后端 open_in_system 校验后打开——目录进资源管理器,
   * 文件用它的默认程序。目标不存在或越出文档目录时会弹提示,不再静默失败。
   */
  const openHref = useCallback(
    async (href: string) => {
      const docPath = tab.path;
      if (!docPath || isUrlHref(href)) {
        try {
          await openUrl(href);
        } catch {
          window.open(href, "_blank");
        }
        return;
      }
      const resolved = fileUrlToPath(href) ?? resolveLocalPath(href, dirnameOf(docPath));
      if (MD_EXTENSIONS.test(resolved)) {
        void useTabs.getState().openPath(resolved);
        return;
      }
      try {
        await openInSystem(docPath, resolved);
      } catch (err) {
        // 目标不存在、越出文档目录、系统拒绝打开——统一抛出后端给的文案。
        console.warn("打开链接失败:", resolved, err);
        useNotice.getState().show(String(err));
      }
    },
    [tab.path],
  );
  // 预览的渲染源。编辑期间预览打字只更新 store 里的 draft,不跟进
  // previewSource(deps 故意不含 draft),否则 React 会重设 innerHTML、光标丢失;
  // 它只在边界时刻同步:挂载、外部重载、视图切换、编辑开关切换。
  const [previewSource, setPreviewSource] = useState(() => tab.draft ?? tab.content);
  useEffect(() => {
    const t = useTabs.getState().tabs.find((x) => x.id === tab.id);
    const src = t?.draft ?? t?.content ?? "";
    // 草稿相对已保存内容新增了图片引用时(代码视图新写/预览编辑),先把它们
    // 写进 asset 白名单再提交渲染源;否则首帧请求会被拒且 <img> 不重试。
    if (!t?.path || t.draft === null || t.draft === t.content) {
      setPreviewSource(src);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const r = renderFull(src, dirnameOf(t.path as string));
        await allowAssets(t.path as string, r.assetPaths);
      } catch (e) {
        console.error("asset preflight failed:", e);
      }
      if (alive) setPreviewSource(src);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在边界时刻同步
  }, [tab.content, tab.id, viewMode]);
  const { html, assetPaths, frontmatter, isMarp } = useMemo(() => {
    if (tab.error) {
      return { html: "", assetPaths: [] as string[], frontmatter: null, isMarp: false };
    }
    if (!tab.path) {
      return { html: "", assetPaths: [] as string[], frontmatter: null, isMarp: false };
    }
    try {
      return renderFull(previewSource, baseDir);
    } catch (e) {
      console.error("render failed:", e);
      return { html: "", assetPaths: [] as string[], frontmatter: null, isMarp: false };
    }
  }, [previewSource, tab.error, tab.path, baseDir]);

  // 代码视图:编辑时高亮层跟随 draft 实时刷新(输入 → store → 重高亮)。
  const codeSource = tab.draft ?? tab.content;
  const { codeHtml, sourceHeadings } = useMemo(() => {
    if (viewMode !== "code" || tab.error || !tab.path) {
      return { codeHtml: "", sourceHeadings: [] as SourceHeading[] };
    }
    const headings = extractHeadingsFromSource(codeSource);
    let highlighted: string;
    try {
      highlighted = hljs.highlight(codeSource, { language: "markdown" }).value;
    } catch (e) {
      console.error("highlight failed:", e);
      return { codeHtml: "", sourceHeadings: headings };
    }
    const idByLine = new Map(headings.map((h) => [h.line, `mdc-h${h.line}`]));
    const codeHtml = splitHighlightedLines(highlighted)
      .map((l, i) => {
        const id = idByLine.get(i);
        return id
          ? `<span id="${id}" class="md-src-heading">${l}</span>`
          : `<span>${l}</span>`;
      })
      .join("\n");
    return { codeHtml, sourceHeadings: headings };
  }, [codeSource, tab.path, tab.error, viewMode]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const codePreRef = useRef<HTMLPreElement | null>(null);
  const lastTabIdRef = useRef(tab.id);
  const scrollRaf = useRef(0);
  const userScrolledRef = useRef(false);
  // 阅读位置落盘去抖:scrollend 不是所有 WebView 版本都支持,这里再兜一层。
  const positionSaveTimerRef = useRef(0);

  // Post-render pass: TOC extraction, observer, copy buttons, link handlers.
  // 代码视图:目录从原始源码解析,滚动跟随观察代码里的标题行 span。
  useEffect(() => {
    if (viewMode === "code") {
      const pre = codePreRef.current;
      if (!pre || !tab.path) return;
      setEntries(sourceHeadings.map((h) => ({ id: `mdc-h${h.line}`, text: h.text, level: h.level })));
      const observer = new IntersectionObserver(
        (entriesObs) => {
          if (isObserverPaused()) return;
          for (const entry of entriesObs) {
            if (entry.isIntersecting) {
              setActive(entry.target.id);
              break;
            }
          }
        },
        { rootMargin: "-80px 0px -70% 0px", threshold: 0 },
      );
      pre.querySelectorAll("span.md-src-heading").forEach((h) => observer.observe(h));
      // 卸载(切走/回首页)时清空目录;重挂载会立即重新提取
      return () => {
        observer.disconnect();
        setEntries([]);
      };
    }
    const article = articleRef.current;
    if (!article || !tab.path) return;

    // 富块:Mermaid、Graphviz、Vega/Vega-Lite、Chart.js。预览与编辑模式
    // 同样生效;源码在代码视图中编辑。异步进行,容器被重渲染替换后自动放弃。
    void renderRichBlocks(article, isDark, {
      root: useWorkspace.getState().root ?? undefined,
      fromPath: tab.path,
    }).catch((e) =>
      console.error("rich block render failed:", e),
    );

    // 兜底自愈:若有图片请求仍抢在白名单写入之前到达(未被上层路径覆盖的
    // 时序),它会被拒且 <img> 不重试。白名单就绪后,对仍处于失败状态
    // (complete 且 naturalWidth 为 0)的本地图重发一次请求。
    if (tab.path && assetPaths.length > 0) {
      const docPath = tab.path;
      void allowAssets(docPath, assetPaths)
        .catch(() => {})
        .then(() => {
          article.querySelectorAll("img").forEach((img) => {
            if (!isLocalImageSrc(img.currentSrc || img.src)) return;
            if (img.complete && img.naturalWidth === 0) {
              img.src = img.getAttribute("src") ?? img.src;
            }
          });
        });
    }

    setEntries(extractToc(article));

    const headings = article.querySelectorAll("h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]");
    const observer = new IntersectionObserver(
      (entriesObs) => {
        if (isObserverPaused()) return;
        for (const entry of entriesObs) {
          if (entry.isIntersecting) {
            setActive(entry.target.id);
            break;
          }
        }
      },
      { rootMargin: "-80px 0px -70% 0px", threshold: 0 },
    );
    headings.forEach((h) => observer.observe(h));

    // Code copy buttons.
    article.querySelectorAll("pre").forEach((pre) => {
      // mermaid 错误框里的 pre 是提示信息,不是可复制的源码
      if (pre.closest(".md-mermaid, .md-rich")) return;
      if (pre.querySelector(".code-copy-btn")) return;
      const btn = document.createElement("button");
      btn.className = "code-copy-btn";
      btn.textContent = i18n.t("viewer.code.copy");
      btn.addEventListener("click", () => {
        const code = pre.querySelector("code");
        const text = code?.textContent ?? pre.textContent ?? "";
        navigator.clipboard.writeText(text).then(() => {
          btn.textContent = i18n.t("viewer.code.copied");
          setTimeout(() => (btn.textContent = i18n.t("viewer.code.copy")), 1500);
        });
      });
      pre.appendChild(btn);
    });

    // Link handling: external URLs → system browser; local paths → in-app
    // (markdown) or system (everything else).
    // Wiki 链接:按工作区解析目标后直接打开(Ctrl/Cmd + 点击打开,普通点击放置光标编辑)。
    article.querySelectorAll("a.wiki-link").forEach((el) => {
      const link = el as HTMLAnchorElement;
      link.addEventListener("click", async (e) => {
        e.preventDefault();
        // 只读模式:单击即可跳转;编辑模式:普通点击放置光标,需 Ctrl/Cmd 才打开。
        if (!readOnly && !(e.ctrlKey || e.metaKey)) return;
        const target = link.getAttribute("data-wiki-target");
        const workspaceRoot = useWorkspace.getState().root;
        if (!target || !workspaceRoot || !tab.path) return;
        try {
          const resolved = await resolveWikiTarget(workspaceRoot, tab.path, target);
          if (resolved.path) void useTabs.getState().openPath(resolved.path);
        } catch (err) {
          console.warn("wiki link resolve failed:", target, err);
        }
      });
    });
    article.querySelectorAll("a[href]").forEach((el) => {
      const link = el as HTMLAnchorElement;
      if (link.classList.contains("wiki-link")) return;
      const href = link.getAttribute("href") ?? "";
      if (!href || href.startsWith("#")) return;
      link.addEventListener("click", (e) => {
        e.preventDefault();
        // 统一编辑模式下,普通点击放置光标,Ctrl/Cmd + 点击打开链接;
        // 只读模式下普通点击直接打开。
        if (!readOnly && !(e.ctrlKey || e.metaKey)) return;
        void openHref(href);
      });
    });

    return () => {
      observer.disconnect();
      // 卸载(切走/回首页)时清空目录;重挂载会立即重新提取
      setEntries([]);
    };
  }, [viewMode, html, codeHtml, sourceHeadings, tab.path, isDark, assetPaths, setEntries, setActive, openHref, readOnly]);

  // 预览编辑:contentEditable 的变更 → 段落级映射回源码草稿。预览 DOM 不重渲染,
  // 光标不丢;400ms 去抖把同一块的多条变更合并成一次替换。行号在 patch 间会漂移,
  // 由 applyLinePatches 的累计 delta + 事后重 stamp 属性保证下一轮仍能定位。
  // 图片缩放/替换这类属性变更 MutationObserver 收不到,走 dirtyBlocksRef 手动入队。
  const previewMutationsRef = useRef<MutationRecord[]>([]);
  const dirtyBlocksRef = useRef<Set<HTMLElement>>(new Set());
  const patchTimerRef = useRef(0);
  const flushPreviewEdits = useCallback(() => {
    window.clearTimeout(patchTimerRef.current);
    patchTimerRef.current = 0;
    const article = articleRef.current;
    if (!article || !tab.path) return;
    const pending = previewMutationsRef.current;
    previewMutationsRef.current = [];
    // React 重设 innerHTML 会产生 target=article、同时有增有删的整树替换记录,
    // 那不是用户编辑,整批丢弃(下一轮输入即恢复正常)。
    if (pending.some((m) => m.target === article && m.removedNodes.length > 0 && m.addedNodes.length > 0)) {
      dirtyBlocksRef.current.clear();
      return;
    }
    const state = useTabs.getState();
    const t = state.tabs.find((x) => x.id === tab.id);
    if (!t) return;
    const res = collectPatches(article, pending);
    for (const el of Array.from(dirtyBlocksRef.current)) {
      dirtyBlocksRef.current.delete(el);
      if (!article.contains(el)) continue;
      const patch = patchFromBlock(el);
      if (patch) res.patches.push(patch);
    }
    res.patches.sort((a, b) => a.start - b.start);
    if (res.fallback) {
      // 少数无法定位的变更:整篇降级转换,保证编辑不丢。
      console.warn("preview edit: 段落定位失败,整篇转换");
      state.setDraft(tab.id, articleToMarkdown(article));
      return;
    }
    if (res.patches.length === 0) return;
    const source = t.draft ?? t.content;
    const applied = applyLinePatches(source, res.patches, frontmatterLineOffset(source));
    state.setDraft(tab.id, applied.text);
    for (const rm of applied.remapped) {
      rm.el.dataset.sourceLine = String(rm.start);
      rm.el.dataset.sourceEnd = String(rm.end);
    }
    const patched = new Set(applied.remapped.map((r) => r.el));
    article.querySelectorAll<HTMLElement>("[data-source-line]").forEach((el) => {
      if (patched.has(el)) return;
      const s = Number(el.dataset.sourceLine);
      const d = shiftForLine(applied.shifts, s);
      el.dataset.sourceLine = String(s + d);
      el.dataset.sourceEnd = String(Number(el.dataset.sourceEnd ?? s) + d);
    });
  }, [tab.id, tab.path]);
  const schedulePreviewPatch = useCallback(() => {
    if (patchTimerRef.current) return;
    patchTimerRef.current = window.setTimeout(flushPreviewEdits, 250);
  }, [flushPreviewEdits]);
  /** 程序化改动(缩放/替换图片)后手动把所在块标记为待重转换。 */
  const markBlockDirty = useCallback(
    (el: Element) => {
      const block = el.closest<HTMLElement>("[data-source-line]");
      if (!block || block.parentElement !== articleRef.current) return;
      dirtyBlocksRef.current.add(block);
      schedulePreviewPatch();
    },
    [schedulePreviewPatch],
  );

  // 图片属性类修改(缩放/替换)不进浏览器的撤销栈,自建一层。规则:一旦发生
  // 原生编辑(打字),这层作废、清空,撤销交回浏览器栈——保证两条栈不打架。
  interface ImageUndoOp {
    revert: () => void;
    apply: () => void;
  }
  const imgUndoRef = useRef<ImageUndoOp[]>([]);
  const imgRedoRef = useRef<ImageUndoOp[]>([]);
  /** 最近一次字号应用的 px;用于把撤销/重放出来的标记 span 修回目标值。 */
  const lastFontPxRef = useRef<number | null>(null);
  const fixMarkerSpans = useCallback(
    (px: number | null) => {
      const article = articleRef.current;
      if (!article || px === null) return;
      article.querySelectorAll<HTMLElement>('span[style*="font-size"]').forEach((el) => {
        if (el.style.fontSize.includes("xxx-large")) {
          el.style.fontSize = `${px}px`;
          markBlockDirty(el);
        }
      });
    },
    [markBlockDirty],
  );
  const pushImageOp = useCallback(
    <V,>(img: HTMLImageElement, mutate: (v: V) => void, before: V, after: V) => {
      const block = img.closest<HTMLElement>("[data-source-line]");
      const mark = () => {
        if (block && block.parentElement === articleRef.current) {
          dirtyBlocksRef.current.add(block);
          schedulePreviewPatch();
        }
      };
      const op: ImageUndoOp = {
        revert: () => {
          mutate(before);
          mark();
        },
        apply: () => {
          mutate(after);
          mark();
        },
      };
      imgUndoRef.current.push(op);
      imgRedoRef.current = [];
      mutate(after);
      mark();
    },
    [schedulePreviewPatch],
  );
  const menuUndo = useCallback(() => {
    const op = imgUndoRef.current.pop();
    if (op) {
      imgRedoRef.current.push(op);
      op.revert();
      return;
    }
    // 菜单点击让正文失焦,execCommand 需要编辑区持有焦点才生效。
    articleRef.current?.focus();
    document.execCommand("undo");
    // 原生重放字号命令会带出标记 span,修回目标 px。
    fixMarkerSpans(lastFontPxRef.current);
  }, [fixMarkerSpans]);
  const menuRedo = useCallback(() => {
    const op = imgRedoRef.current.pop();
    if (op) {
      imgUndoRef.current.push(op);
      op.apply();
      return;
    }
    articleRef.current?.focus();
    document.execCommand("redo");
    fixMarkerSpans(lastFontPxRef.current);
  }, [fixMarkerSpans]);
  // 外部重载后操作记录失效。
  useEffect(() => {
    imgUndoRef.current = [];
    imgRedoRef.current = [];
  }, [tab.content]);

  // Ctrl+Z / Ctrl+Y(Ctrl+Shift+Z):默认**不拦截**,交给 Chromium 的 contentEditable
  // 原生撤销栈 —— 之前一律 preventDefault + execCommand("undo") 会让原生撤销失效
  // (execCommand 在 WebView2 里对 contentEditable 的历史经常是 no-op)。
  // 只有图片缩放/替换这类我们自己维护的操作栈有待撤销项时才接管。
  useEffect(() => {
    if (!editable || viewMode !== "preview") return;
    const onUndoKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        if (imgUndoRef.current.length > 0) {
          e.preventDefault();
          menuUndo();
        }
        return;
      }
      if (key === "y" || (key === "z" && e.shiftKey)) {
        if (imgRedoRef.current.length > 0) {
          e.preventDefault();
          menuRedo();
        }
      }
    };
    window.addEventListener("keydown", onUndoKey);
    return () => window.removeEventListener("keydown", onUndoKey);
  }, [editable, viewMode, menuUndo, menuRedo]);
  useEffect(() => {
    if (!editable || viewMode !== "preview") return;
    const article = articleRef.current;
    if (!article || !tab.path) return;
    const observer = new MutationObserver((muts) => {
      // Mermaid 后处理会异步替换代码块内容;这不是用户编辑,不能写回草稿。
      const relevant = muts.filter((m) => {
        if (m.target instanceof Element && m.target.closest(".md-mermaid")) return false;
        for (const node of [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)]) {
          if (node instanceof Element && node.closest(".md-mermaid")) return false;
        }
        return true;
      });
      if (relevant.length === 0) return;
      // 原生编辑(打字/insertHTML/字号命令)发生后,图片属性操作的自建撤销栈作废。
      imgUndoRef.current = [];
      imgRedoRef.current = [];
      previewMutationsRef.current.push(...relevant);
      schedulePreviewPatch();
    });
    observer.observe(article, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      flushPreviewEdits(); // 切视图/卸载前把未落盘的编辑写进草稿
    };
  }, [editable, viewMode, tab.id, tab.path, schedulePreviewPatch, flushPreviewEdits]);

  // 选区浮动面板(块级类型 + 行内格式)+ 光标上下文语法显隐
  const [selectionBar, setSelectionBar] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!editable || viewMode !== "preview") {
      setSelectionBar(null);
      return;
    }

    /** 按当前选区重算面板位置;选区不在正文里或已滚出视口时收起。 */
    const positionBar = () => {
      const article = articleRef.current;
      const sel = window.getSelection();
      if (!article || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionBar(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!article.contains(range.commonAncestorContainer) || !sel.toString().trim()) {
        setSelectionBar(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelectionBar(null);
        return;
      }
      // 选区整体滚出视口后不再跟着,避免面板挂在屏幕边缘。
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        setSelectionBar(null);
        return;
      }
      const panelW = 300;
      const panelH = 96;
      setSelectionBar({
        x: Math.max(
          panelW / 2 + 8,
          Math.min(window.innerWidth - panelW / 2 - 8, rect.left + rect.width / 2),
        ),
        y: Math.max(8, rect.top - panelH - 10),
      });
    };

    const onSelectionChange = () => {
      const article = articleRef.current;
      if (article) syncActiveSyntaxMarkers(article);
      positionBar();
    };

    // 滚动/缩放时选区本身不变,但它的屏幕坐标会变:必须按帧重算,
    // 否则面板会一直停在打开时的位置(用户拖滚动条时最明显)。
    let raf = 0;
    const onViewportChange = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        positionBar();
      });
    };

    document.addEventListener("selectionchange", onSelectionChange);
    // capture=true:正文用的是内层滚动容器,scroll 不冒泡到 window。
    document.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [editable, viewMode]);

  const onArticleInput = useCallback(() => {
    const article = articleRef.current;
    if (!article || !editable || viewMode !== "preview") return;
    const blockChanged = tryBlockInputRule(article, "input");
    if (!blockChanged) {
      tryInlineInputRule(article);
    } else {
      setEntries(extractToc(article));
    }
    syncActiveSyntaxMarkers(article);
  }, [editable, viewMode, setEntries]);

  const onArticleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (!editable || viewMode !== "preview") return;
      const article = articleRef.current;
      if (!article) return;
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        const converted = tryBlockInputRule(article, "enter");
        if (converted) {
          e.preventDefault();
          syncActiveSyntaxMarkers(article);
        }
      }
    },
    [editable, viewMode],
  );

  const toggleInlineCodeSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const parentCode = (
      range.commonAncestorContainer instanceof Element
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement
    )?.closest("code");
    if (parentCode && !parentCode.closest("pre")) {
      const text = document.createTextNode(parentCode.textContent ?? "");
      parentCode.replaceWith(text);
      return;
    }
    const code = document.createElement("code");
    code.textContent = range.toString();
    range.deleteContents();
    range.insertNode(code);
    sel.removeAllRanges();
    const next = document.createRange();
    next.selectNodeContents(code);
    sel.addRange(next);
  }, []);

  /** 行内语义标签:选中则包裹,已在该标签内则还原为纯文本。
   *  `mark`/`sup`/`sub`/`ins` 在 backconvert 里都有对应 markdown 规则
   *  (`==`/`^`/`~`/`++`),所以存盘不会丢格式。 */
  const toggleInlineTag = useCallback(
    (tag: "mark" | "sup" | "sub" | "ins") => {
      const article = articleRef.current;
      const sel = window.getSelection();
      if (!article || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const ancestor =
        range.commonAncestorContainer instanceof Element
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      const existing = ancestor?.closest(tag);
      if (existing && article.contains(existing)) {
        const text = document.createTextNode(existing.textContent ?? "");
        existing.replaceWith(text);
        const block = text.parentElement?.closest<HTMLElement>("[data-source-line]");
        if (block) markBlockDirty(block);
        return;
      }
      const el = document.createElement(tag);
      el.textContent = range.toString();
      range.deleteContents();
      range.insertNode(el);
      sel.removeAllRanges();
      const next = document.createRange();
      next.selectNodeContents(el);
      sel.addRange(next);
      const block = el.closest<HTMLElement>("[data-source-line]");
      if (block) markBlockDirty(block);
    },
    [markBlockDirty],
  );

  /** 行内公式:把选中文本当 TeX 渲染;TeX 原文留在 annotation 里,回写仍是 `$...$`。 */
  const insertInlineMath = useCallback(() => {
    const article = articleRef.current;
    const sel = window.getSelection();
    if (!article || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    const tex = range.toString().trim();
    if (!tex) return;
    try {
      const wrapper = document.createElement("span");
      wrapper.innerHTML = katex.renderToString(tex, { throwOnError: false, strict: "ignore" });
      const rendered = wrapper.firstElementChild;
      if (!rendered) return;
      range.deleteContents();
      range.insertNode(rendered);
      sel.removeAllRanges();
      const next = document.createRange();
      next.selectNodeContents(rendered);
      sel.addRange(next);
      const block =
        rendered instanceof HTMLElement
          ? rendered.closest<HTMLElement>("[data-source-line]")
          : null;
      if (block) markBlockDirty(block);
    } catch (e) {
      console.warn("行内公式渲染失败:", e);
    }
  }, [markBlockDirty]);

  /** 选中文字 → 包成链接。URL 用原生 prompt 收(不是常驻 UI,不值得为它做一套弹窗)。 */
  const wrapSelectionLink = useCallback(() => {
    const article = articleRef.current;
    const sel = window.getSelection();
    if (!article || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0).cloneRange();
    const text = range.toString();
    if (!text.trim()) return;
    const url = window.prompt(i18n.t("viewer.menu.linkPrompt"), "https://");
    if (!url || !url.trim()) return;
    const link = document.createElement("a");
    link.setAttribute("href", url.trim());
    link.textContent = text;
    if (/^https?:\/\//i.test(url.trim())) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
    range.deleteContents();
    range.insertNode(link);
    const block = link.closest<HTMLElement>("[data-source-line]");
    if (block) markBlockDirty(block);
    sel.removeAllRanges();
    const next = document.createRange();
    next.selectNodeContents(link);
    sel.addRange(next);
  }, [markBlockDirty]);

  /**
   * 把「选区所在的块」整体换成另一种结构(正文/标题/引用/列表/代码块/公式块/表格/分割线)。
   *
   * 交互:选中文字 → 浮动栏「转换为」→ 选类型。选区落在哪个块,就改哪个块,
   * 不用回到行首敲 ######。只改 DOM,回写仍走 previewEdit 的段落映射,
   * 新块继承原块的 data-source-line / data-source-end。
   */
  const transformBlock = useCallback(
    (kind: BlockKind) => {
      const article = articleRef.current;
      const sel = window.getSelection();
      if (!article || !sel || sel.rangeCount === 0) return;
      const node = sel.anchorNode;
      if (!node || !article.contains(node)) return;
      let block: HTMLElement | null = node instanceof HTMLElement ? node : node.parentElement;
      while (block && block.parentElement !== article) block = block.parentElement;
      if (!block || block.parentElement !== article) return;
      // 富块(Mermaid/Vega/Chart)和原始 HTML 块不参与结构转换,避免破坏其源码。
      if (block.classList.contains("md-rich") || block.dataset.rawHtml !== undefined) return;
      const start = block.dataset.sourceLine;
      const end = block.dataset.sourceEnd;
      if (start === undefined || end === undefined) return;

      const children = () => Array.from(block!.childNodes).map((n) => n.cloneNode(true));
      const text = (block.textContent ?? "").trim();
      const wrap = (tag: string, kids: Node[]) => {
        const el = document.createElement(tag);
        for (const kid of kids) el.appendChild(kid);
        return el;
      };
      const makeList = (tag: "ul" | "ol", task: boolean) => {
        const li = wrap("li", children());
        if (task) {
          li.classList.add("task-list-item");
          const box = document.createElement("input");
          box.type = "checkbox";
          box.className = "task-list-item-checkbox";
          li.insertBefore(box, li.firstChild);
        }
        const list = wrap(tag, [li]);
        if (task) list.classList.add("contains-task-list");
        return list;
      };

      let next: HTMLElement;
      switch (kind) {
        case "paragraph":
          next = wrap("p", children());
          break;
        case "h1":
        case "h2":
        case "h3":
        case "h4":
        case "h5":
        case "h6":
          next = wrap(kind, children());
          break;
        case "quote": {
          const p = wrap("p", children());
          next = wrap("blockquote", [p]);
          break;
        }
        case "ul":
          next = makeList("ul", false);
          break;
        case "ol":
          next = makeList("ol", false);
          break;
        case "task":
          next = makeList("ul", true);
          break;
        case "code": {
          const code = document.createElement("code");
          code.textContent = text;
          next = wrap("pre", [code]);
          break;
        }
        case "math": {
          const holder = document.createElement("div");
          holder.innerHTML = katex.renderToString(text || "x", {
            displayMode: true,
            throwOnError: false,
            strict: "ignore",
          });
          const rendered = holder.firstElementChild;
          if (!(rendered instanceof HTMLElement)) return;
          // 和渲染器一致的外层 <section>:回写时整块转成 `$$…$$`。
          next = wrap("section", [rendered]);
          break;
        }
        case "table": {
          const table = document.createElement("table");
          const thead = document.createElement("thead");
          const headRow = document.createElement("tr");
          const headers = ["列 1", "列 2"];
          if (text) headers[0] = text;
          for (const h of headers) {
            const th = document.createElement("th");
            th.textContent = h;
            headRow.appendChild(th);
          }
          thead.appendChild(headRow);
          const tbody = document.createElement("tbody");
          const bodyRow = document.createElement("tr");
          for (let i = 0; i < headers.length; i++) bodyRow.appendChild(document.createElement("td"));
          tbody.appendChild(bodyRow);
          table.append(thead, tbody);
          next = table;
          break;
        }
        case "hr":
          next = document.createElement("hr");
          break;
        default:
          return;
      }

      next.dataset.sourceLine = start;
      next.dataset.sourceEnd = end;
      block.replaceWith(next);
      markBlockDirty(next);

      // 光标落到新块末尾(分割线没有内容,放到它后面),方便接着输入。
      sel.removeAllRanges();
      const range = document.createRange();
      if (kind === "hr") {
        range.setStartAfter(next);
      } else {
        range.selectNodeContents(next);
        range.collapse(false);
      }
      sel.addRange(range);
    },
    [markBlockDirty],
  );

  // ---- 内容区右键菜单(替代 WebView2 默认菜单)与图片编辑 ----
  const [menu, setMenu] = useState<{ x: number; y: number; target: Element } | null>(null);
  const [resizeHandle, setResizeHandle] = useState<{
    img: HTMLImageElement;
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const codeTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

  /** 选图 → 归档到文档目录(已在目录内则原地引用)→ 拿到 markdown 相对路径与 asset URL。 */
  const pickImage = useCallback(async (): Promise<{ rel: string; src: string } | null> => {
    if (!tab.path) return null;
    const abs = await openImageDialog();
    if (!abs) return null;
    const imported = await importImage(tab.path, abs);
    await allowAssets(tab.path, [imported.abs]).catch((e) => console.error("asset allow failed:", e));
    return { rel: imported.rel, src: convertFileSrc(imported.abs) };
  }, [tab.path]);

  /** 预览:在当前光标处插入图片(光标不在文档内则定位到文末插入)。
   *  统一走 execCommand("insertHTML"),天然进入浏览器撤销栈。 */
  const insertImageAtCaret = useCallback(async () => {
    const picked = await pickImage();
    const article = articleRef.current;
    if (!picked || !article) return;
    const html = `<img src="${escapeAttr(picked.src)}" data-original-src="${escapeAttr(picked.rel)}" alt="${t("viewer.image.alt")}">`;
    article.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !article.contains(sel.anchorNode)) {
      const range = document.createRange();
      range.selectNodeContents(article);
      range.collapse(false); // 光标移到文末
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    document.execCommand("insertHTML", false, html);
  }, [pickImage]);

  const replaceImage = useCallback(
    async (img: HTMLImageElement) => {
      const picked = await pickImage();
      if (!picked) return;
      const before: [string, string] = [
        img.getAttribute("src") ?? "",
        img.dataset.originalSrc ?? "",
      ];
      const after: [string, string] = [picked.src, picked.rel];
      pushImageOp(
        img,
        (v: [string, string]) => {
          img.setAttribute("src", v[0]);
          img.dataset.originalSrc = v[1];
        },
        before,
        after,
      );
    },
    [pickImage, pushImageOp],
  );

  /** 缩放:ratio 用于预设(1 = 清除 width 回原始),px 用于自定义。
   *  属性修改不进浏览器的 contentEditable 撤销栈,自建一层图片操作栈。 */
  const resizeImage = useCallback(
    (img: HTMLImageElement, ratio?: number, px?: number) => {
      if (px === undefined && ratio === undefined) return;
      const oldWidth = img.getAttribute("width");
      const newWidth = ratio === 1 ? null : String(px ?? Math.max(16, Math.round(img.naturalWidth * (ratio ?? 1))));
      pushImageOp(
        img,
        (v: string | null) => (v === null ? img.removeAttribute("width") : img.setAttribute("width", v)),
        oldWidth,
        newWidth,
      );
    },
    [pushImageOp],
  );

  // 代码视图 textarea 的剪贴板操作(setRangeText;粘贴来自插件读取)。
  const textareaCopy = useCallback(
    (op: "copy" | "cut") => {
      const ta = codeTextareaRef.current;
      if (!ta) return;
      ta.focus(); // 菜单点击让 textarea 失焦,先还原焦点再取选区。
      const text = codeSource.slice(ta.selectionStart, ta.selectionEnd);
      if (!text) return;
      void navigator.clipboard.writeText(text).catch(() => {});
      if (op === "cut") {
        updateDraft(tab.id, codeSource.slice(0, ta.selectionStart) + codeSource.slice(ta.selectionEnd));
      }
    },
    [codeSource, tab.id, updateDraft],
  );
  const textareaPaste = useCallback(async () => {
    const ta = codeTextareaRef.current;
    if (!ta) return;
    const text = await readClipboardText();
    if (!text) return;
    const start = ta.selectionStart;
    updateDraft(tab.id, codeSource.slice(0, start) + text + codeSource.slice(ta.selectionEnd));
    requestAnimationFrame(() => {
      ta.focus();
      ta.selectionStart = ta.selectionEnd = start + text.length;
    });
  }, [codeSource, tab.id, updateDraft]);

  // 菜单打开时的选区快照:点进输入框/菜单会丢失正文选区,依赖选区的操作
  // (字号/布局/加粗/剪切/复制)先从这里恢复。Range 是活对象,会随编辑自动调整。
  const menuSelRangeRef = useRef<Range | null>(null);
  const restoreMenuSelection = useCallback((): boolean => {
    const article = articleRef.current;
    const sel = window.getSelection();
    const saved = menuSelRangeRef.current;
    if (!article || !sel || !saved) return false;
    try {
      if (!article.contains(saved.commonAncestorContainer)) return false;
      // 无条件从快照恢复:活选区在输入框/菜单交互后状态不可信,
      // 每次应用都确定地落在右键时的同一段文字上。
      sel.removeAllRanges();
      sel.addRange(saved);
      return !sel.isCollapsed;
    } catch {
      return false;
    }
  }, []);

  /** 选区字号:走浏览器原生 execCommand("fontSize")——它能正确处理跨元素、
   *  部分选区并进入原生撤销栈。三步:styleWithCSS 打开 CSS 模式 → fontSize 7
   *  给选区打出 xxx-large 标记 span → 把标记统一修回目标 px。连续调整的关键:
   *  应用后用标记 span 的范围刷新快照(原 Range 引用的文字节点被命令拆散,
   *  不刷新下一次恢复的就是塌陷选区)。 */
  const applySelectionFontSize = useCallback(
    (px: number) => {
      const article = articleRef.current;
      if (!article) return;
      article.focus();
      if (!restoreMenuSelection()) return;
      lastFontPxRef.current = px;
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand("fontSize", false, "7"); // 打标记,标记 span 由此产生
      fixMarkerSpans(px);
      // 应用后刷新快照 + 把选区套回正文(视觉保持高亮)。
      try {
        const sel2 = window.getSelection();
        // 只找本次选区范围内的标记 span(文档里可能有更早调整过的)。
        const sel = window.getSelection();
        const anchor =
          sel && sel.rangeCount > 0
            ? sel.anchorNode instanceof Element
              ? sel.anchorNode
              : sel.anchorNode?.parentElement
            : null;
        const target = anchor?.closest<HTMLElement>('span[style*="font-size"]');
        if (sel2 && target && article.contains(target)) {
          const r = document.createRange();
          r.selectNodeContents(target);
          sel2.removeAllRanges();
          sel2.addRange(r);
          menuSelRangeRef.current = r.cloneRange();
        }
      } catch {
        /* 选区刷新失败不影响应用本身 */
      }
    },
    [fixMarkerSpans, restoreMenuSelection],
  );

  /** 选区所在块的对齐:写 align 属性(p/h/div),清除传 null。
   *  属性修改不进浏览器撤销栈,同样接入自建操作栈(整组一次撤销)。 */
  const alignSelectedBlocks = useCallback(
    (align: "left" | "center" | "right" | null) => {
      const article = articleRef.current;
      if (!article) return;
      article.focus();
      if (!restoreMenuSelection()) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const touched: HTMLElement[] = [];
      for (const block of Array.from(article.children)) {
        if (block instanceof HTMLElement && range.intersectsNode(block)) touched.push(block);
      }
      if (touched.length === 0) return;
      const states = touched.map((b) => ({ b, before: b.getAttribute("align") }));
      const applyOp = () => {
        states.forEach(({ b }) => {
          if (align) b.setAttribute("align", align);
          else b.removeAttribute("align");
          markBlockDirty(b);
        });
      };
      const revertOp = () => {
        states.forEach(({ b, before }) => {
          if (before) b.setAttribute("align", before);
          else b.removeAttribute("align");
          markBlockDirty(b);
        });
      };
      imgUndoRef.current.push({ revert: revertOp, apply: applyOp });
      imgRedoRef.current = [];
      applyOp();
      // 不清选区:重开菜单时布局高亮仍可读。
    },
    [markBlockDirty],
  );

  /** 按右键位置/目标构建菜单条目。 */
  const buildMenuEntries = useCallback(
    (target: Element): MenuEntry[] => {
      const img = target.closest("img");
      const link = target.closest("a");
      const sel = selectionText();

      // 只读模式:菜单只保留"不会改内容"的操作(复制/打开链接/全选)。
      // 编辑命令(cut/paste/撤销/插入图片)在只读下无意义,干脆不出现。
      if (readOnly) {
        const readOnlyEntries: MenuEntry[] = [
          {
            type: "item",
            label: t("viewer.menu.copy"),
            icon: <Copy size={14} />,
            disabled: sel.length === 0,
            onClick: () => {
              const text = window.getSelection()?.toString() ?? sel;
              if (text) void navigator.clipboard.writeText(text).catch(() => {});
            },
          },
        ];
        const roHref = link?.getAttribute("href");
        if (roHref) {
          readOnlyEntries.push({
            type: "item",
            label: t("viewer.menu.openLink"),
            icon: <ExternalLink size={14} />,
            onClick: () => void openHref(roHref),
          });
        }
        readOnlyEntries.push(
          { type: "sep" },
          {
            type: "item",
            label: t("viewer.menu.selectAll"),
            onClick: () => {
              const scope = articleRef.current ?? target;
              window.getSelection()?.selectAllChildren(scope);
            },
          },
        );
        return readOnlyEntries;
      }

      if (viewMode === "code") {
        const ta = codeTextareaRef.current;
        const hasSel = !!ta && ta.selectionStart < ta.selectionEnd;
        return [
          { type: "item", label: t("viewer.menu.cut"), icon: <Scissors size={14} />, disabled: !hasSel, onClick: () => textareaCopy("cut") },
          { type: "item", label: t("viewer.menu.copy"), icon: <Copy size={14} />, disabled: !hasSel, onClick: () => textareaCopy("copy") },
          { type: "item", label: t("viewer.menu.paste"), icon: <ClipboardPaste size={14} />, onClick: () => void textareaPaste() },
          { type: "sep" },
          {
            type: "item",
            label: t("viewer.menu.selectAll"),
            onClick: () => {
              ta?.focus();
              ta?.select();
            },
          },
        ];
      }

      // 统一所见即所得视图(参考 MarkText 二合一)
      const entries: MenuEntry[] = [
        { type: "item", label: t("viewer.menu.undo"), icon: <Undo2 size={14} />, onClick: menuUndo },
        { type: "item", label: t("viewer.menu.redo"), icon: <Redo2 size={14} />, onClick: menuRedo },
        { type: "sep" },
        {
          type: "item",
          label: t("viewer.menu.cut"),
          icon: <Scissors size={14} />,
          disabled: sel.length === 0,
          onClick: () => {
            articleRef.current?.focus();
            restoreMenuSelection();
            document.execCommand("cut");
          },
        },
        {
          type: "item",
          label: t("viewer.menu.copy"),
          icon: <Copy size={14} />,
          disabled: sel.length === 0,
          onClick: () => {
            articleRef.current?.focus();
            restoreMenuSelection();
            document.execCommand("copy");
          },
        },
        { type: "item", label: t("viewer.menu.paste"), icon: <ClipboardPaste size={14} />, onClick: () => void pasteIntoPreview() },
        { type: "sep" },
        { type: "item", label: t("viewer.menu.insertImage"), icon: <ImagePlus size={14} />, onClick: () => void insertImageAtCaret() },
      ];
      const href = link?.getAttribute("href");
      if (href) {
        entries.push({
          type: "item",
          label: t("viewer.menu.openLink"),
          icon: <ExternalLink size={14} />,
          onClick: () => void openHref(href),
        });
      }
      if (sel.length > 0) {
        // 选中文本:排版(加粗进浏览器撤销栈;字号 span / 对齐 align 由段落映射回源码)。
        // 选区起始块的对齐状态用于高亮当前布局;起始处计算字号作为步进器初值。
        const selBlockAlign =
          sel && window.getSelection()?.anchorNode
            ? ((window.getSelection()!.anchorNode instanceof Element
                ? (window.getSelection()!.anchorNode as Element)
                : window.getSelection()!.anchorNode!.parentElement
              )?.closest("[align]")?.getAttribute("align") ?? null)
            : null;
        const selFontPx = (() => {
          const s = window.getSelection();
          const node = s?.anchorNode;
          const el = node instanceof Element ? node : node?.parentElement;
          if (!el || !articleRef.current?.contains(el)) return undefined;
          const px = Number.parseFloat(getComputedStyle(el).fontSize);
          return Number.isFinite(px) ? Math.round(px) : undefined;
        })();
        entries.push(
          { type: "sep" },
          {
            type: "item",
            label: t("viewer.menu.bold"),
            hint: "Ctrl+B",
            onClick: () => {
              articleRef.current?.focus();
              restoreMenuSelection();
              document.execCommand("bold");
            },
          },
          {
            type: "item",
            label: t("viewer.menu.highlight"),
            icon: <Highlighter size={14} />,
            onClick: () => {
              articleRef.current?.focus();
              restoreMenuSelection();
              toggleInlineTag("mark");
            },
          },
          {
            type: "item",
            label: t("viewer.menu.superscript"),
            icon: <Superscript size={14} />,
            onClick: () => {
              articleRef.current?.focus();
              restoreMenuSelection();
              toggleInlineTag("sup");
            },
          },
          {
            type: "item",
            label: t("viewer.menu.subscript"),
            icon: <Subscript size={14} />,
            onClick: () => {
              articleRef.current?.focus();
              restoreMenuSelection();
              toggleInlineTag("sub");
            },
          },
          {
            type: "item",
            label: t("viewer.menu.underline"),
            icon: <Underline size={14} />,
            onClick: () => {
              articleRef.current?.focus();
              restoreMenuSelection();
              toggleInlineTag("ins");
            },
          },
          {
            type: "item",
            label: t("viewer.menu.inlineMath"),
            icon: <Sigma size={14} />,
            onClick: () => {
              articleRef.current?.focus();
              restoreMenuSelection();
              insertInlineMath();
            },
          },
          {
            type: "custom",
            node: (
              <MenuStepper
                label={t("viewer.menu.fontSize")}
                unit="px"
                value={selFontPx ?? 17}
                step={2}
                min={8}
                max={96}
                onApply={(px) => applySelectionFontSize(px)}
              />
            ),
          },
          {
            type: "custom",
            node: (
              <MenuRow label={t("viewer.menu.layout")}>
                <MenuOpt active={selBlockAlign === "left"} onClick={() => { alignSelectedBlocks("left"); setMenu(null); }}>{t("viewer.menu.alignLeft")}</MenuOpt>
                <MenuOpt active={selBlockAlign === "center"} onClick={() => { alignSelectedBlocks("center"); setMenu(null); }}>{t("viewer.menu.alignCenter")}</MenuOpt>
                <MenuOpt active={selBlockAlign === "right"} onClick={() => { alignSelectedBlocks("right"); setMenu(null); }}>{t("viewer.menu.alignRight")}</MenuOpt>
                <MenuOpt active={selBlockAlign === null} onClick={() => { alignSelectedBlocks(null); setMenu(null); }}>{t("viewer.menu.alignDefault")}</MenuOpt>
              </MenuRow>
            ),
          },
        );
      }
      if (img) {
        entries.push(
          {
            type: "item",
            label: t("viewer.menu.copyImage"),
            icon: <ImageIcon size={14} />,
            disabled: !isLocalImageSrc(img.currentSrc || img.src),
            onClick: () => void copyImage(img).catch((e) => console.warn("复制图片失败:", e)),
          },
          {
            type: "item",
            label: t("viewer.menu.copyImageAddress"),
            icon: <Link2 size={14} />,
            onClick: () =>
              void navigator.clipboard
                .writeText(img.getAttribute("data-original-src") ?? img.src)
                .catch(() => {}),
          },
          { type: "item", label: t("viewer.menu.replaceImage"), icon: <Replace size={14} />, onClick: () => void replaceImage(img) },
        );
        entries.push({ type: "sep" });
        const wAttr = img.getAttribute("width");
        const natural = img.naturalWidth || 0;
        entries.push(
          {
            type: "custom",
            node: (
              <MenuStepper
                label={t("viewer.menu.size")}
                unit="px"
                value={wAttr ? Number(wAttr) : natural || 300}
                onApply={(px) => resizeImage(img, undefined, px)}
              />
            ),
          },
        );
      }
      entries.push(
        { type: "sep" },
        {
          type: "item",
          label: t("viewer.menu.selectAll"),
          onClick: () => {
            const scope = articleRef.current ?? target;
            window.getSelection()?.selectAllChildren(scope);
          },
        },
      );
      return entries;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 菜单条目依赖众多动作回调,均为稳定 useCallback
    [editable, readOnly, viewMode, menuUndo, menuRedo, insertImageAtCaret, replaceImage, resizeImage, textareaCopy, textareaPaste, applySelectionFontSize, alignSelectedBlocks, restoreMenuSelection, openHref, toggleInlineTag, insertInlineMath],
  );

  const pasteIntoPreview = useCallback(async () => {
    const text = await readClipboardText();
    if (!text) return;
    articleRef.current?.focus();
    document.execCommand("insertText", false, text);
  }, []);

  const onContentContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      if (!tab.path) return;
      // 记录打开菜单时的选区快照,供输入框/菜单交互后恢复。
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        menuSelRangeRef.current = sel.getRangeAt(0).cloneRange();
      }
      setMenu({ x: e.clientX, y: e.clientY, target: e.target as Element });
    },
    [tab.path],
  );

  /** 悬停图片时定位拖拽手柄(仅编辑+预览)。 */
  const onArticleMouseOver = useCallback(
    (e: React.MouseEvent) => {
      if (!editable || viewMode !== "preview") return;
      const img = (e.target as Element).closest("img");
      if (!img) {
        setResizeHandle((h) => (h ? null : h));
        return;
      }
      const r = img.getBoundingClientRect();
      setResizeHandle({ img, x: r.left, y: r.top, w: r.width, h: r.height });
    },
    [editable, viewMode],
  );

  const startImageResize = useCallback(
    (e: React.MouseEvent, item: NonNullable<typeof resizeHandle>) => {
      e.preventDefault();
      e.stopPropagation();
      const img = item.img;
      const startX = e.clientX;
      const startW = img.getBoundingClientRect().width;
      const onMove = (ev: MouseEvent) => {
        const maxW = articleRef.current?.getBoundingClientRect().width ?? startW;
        img.style.width = `${Math.max(16, Math.min(startW + (ev.clientX - startX), maxW))}px`;
        const r = img.getBoundingClientRect();
        setResizeHandle({ img, x: r.left, y: r.top, w: r.width, h: r.height });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        const w = Math.round(parseFloat(img.style.width) || startW);
        img.style.width = "";
        // 走 resizeImage:拖拽提交和菜单缩放一样进自建撤销栈。
        resizeImage(img, undefined, w);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [resizeImage],
  );

  // 切视图/关编辑时收起手柄与菜单。
  useEffect(() => {
    setResizeHandle((h) => (h ? null : h));
    setMenu((m) => (m ? null : m));
  }, [editable, viewMode, tab.id]);

  // Scroll restore on tab switch; keep position across content refreshes.
  // userScrolledRef:用户主动滚动后,scrollY 的低频回写不得再反推滚动位置。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (lastTabIdRef.current !== tab.id) {
      lastTabIdRef.current = tab.id;
      userScrolledRef.current = false;
      el.scrollTop = tab.scrollY;
    }
  }, [tab.id, tab.scrollY]);

  // Content (re)loaded: restore the saved scroll unless the user already scrolled.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (lastTabIdRef.current === tab.id && !userScrolledRef.current && tab.scrollY > 0 && el.scrollTop === 0) {
      el.scrollTop = tab.scrollY;
    }
  }, [html, tab.id, tab.scrollY]);

  // 滚动结束后把最终位置写入 store(scrollend)。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScrollEnd = () => {
      setScrollInStore(tab.id, el.scrollTop);
      // 跨会话记忆:同一文件下次(哪怕重启应用)从这儿继续读。
      if (tab.path) useReadingPosition.getState().remember(tab.path, el.scrollTop);
    };
    el.addEventListener("scrollend", onScrollEnd);
    return () => el.removeEventListener("scrollend", onScrollEnd);
  }, [tab.id, tab.path, setScrollInStore]);

  // 卸载前把当前位置落盘(关标签/切文档时可能来不及等 scrollend)。
  useEffect(() => {
    const el = scrollRef.current;
    const path = tab.path;
    return () => {
      window.clearTimeout(positionSaveTimerRef.current);
      if (!el) return;
      // 切标签/关标签时把会话内位置写回 store,下次打开这个标签能接上。
      setScrollInStore(tab.id, el.scrollTop);
      if (path) useReadingPosition.getState().remember(path, el.scrollTop);
    };
  }, [tab.id, tab.path, setScrollInStore]);


  if (!tab.path) {
    return <EmptyState />;
  }

  if (tab.error) {
    return (
      <Box flex={1} overflow="auto" p={8} display="flex" alignItems="flex-start" justifyContent="center">
        <Alert.Root status="error" maxW="560px" variant="subtle">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t("viewer.error.cannotOpen", { name: tab.name })}</Alert.Title>
            <Alert.Description>{tab.error}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      </Box>
    );
  }

  // 滚动:scrollY 限流写入 store(200ms),滚动结束(scrollend)立即落盘,
  // 避免每帧 store 更新引发整树重渲染而掉帧。
  const handleScroll = () => {
    userScrolledRef.current = true;
    setResizeHandle((h) => (h ? null : h));
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const el = scrollRef.current;
      if (!el) return;
      // 滚动期间**不写 zustand store**:tabs 数组一变,App/StatusBar/侧栏都会重渲染,
      // 这是长文档滚动掉帧的主要来源。会话内位置只在 scrollend / 卸载时写一次;
      // 跨会话的阅读位置在这里只做去抖落盘(纯 localStorage,不触发渲染)。
      if (tab.path) {
        window.clearTimeout(positionSaveTimerRef.current);
        positionSaveTimerRef.current = window.setTimeout(() => {
          const cur = scrollRef.current;
          if (cur && tab.path) useReadingPosition.getState().remember(tab.path, cur.scrollTop);
        }, 600);
      }
    });
  };

  return (
    <Box flex={1} position="relative" display="flex" flexDirection="column" minW={0} minH={0}>
      {/* 「只读 + 预览/代码」悬浮在内容区右上角,不单独占一行。
          沉浸阅读模式下顶部有一条 34px 的退出条,整体下移避让,避免两个控件叠在一起。 */}
      {!hideViewToggle && (
        <Box
          position="absolute"
          top={zenMode ? "42px" : "8px"}
          right="16px"
          zIndex={40}
          borderRadius="8px"
          borderWidth="1px"
          borderColor="border.subtle"
          bg="bg.panel"
          boxShadow="sm"
          backdropFilter="blur(8px)"
          display="flex"
          alignItems="center"
          p="2px"
        >
          {/* 只读开关:默认关闭 = 编辑;打开 = 只读(等价 Ctrl+Shift+E)。 */}
          <HStack
            gap={1.5}
            px={1.5}
            h="24px"
            flexShrink={0}
            title={readOnly ? t("shell.readOnlyOffTitle") : t("shell.readOnlyOnTitle")}
          >
            <Text fontSize="2xs" color="fg.muted" userSelect="none">
              {t("shell.readOnly")}
            </Text>
            <Switch.Root
              size="sm"
              checked={readOnly}
              onCheckedChange={(e) => setReadOnly(!!e.checked)}
              aria-label={t("shell.readOnly")}
            >
              <Switch.HiddenInput />
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Root>
          </HStack>
          <Box w="1px" h="16px" bg="border.subtle" mr={0.5} flexShrink={0} />
          <SegmentGroup.Root
            size="xs"
            value={viewMode}
            onValueChange={(e) => {
              const next = e.value as ViewMode;
              withViewTransition(() => setViewMode(next));
            }}
            aria-label={t("viewer.toolbar.switchView")}
          >
            <SegmentGroup.Indicator />
            <SegmentGroup.Item value="preview">
              <SegmentGroup.ItemHiddenInput />
              <SegmentGroup.ItemText display="inline-flex" alignItems="center" gap={1.5}>
                <Eye size={13} />
                {t("viewer.toolbar.preview")}
              </SegmentGroup.ItemText>
            </SegmentGroup.Item>
            <SegmentGroup.Item value="code">
              <SegmentGroup.ItemHiddenInput />
              <SegmentGroup.ItemText display="inline-flex" alignItems="center" gap={1.5}>
                <Code2 size={13} />
                {t("viewer.toolbar.code")}
              </SegmentGroup.ItemText>
            </SegmentGroup.Item>
          </SegmentGroup.Root>
          {isMarp && viewMode === "preview" && (
            <Button
              aria-label={t("viewer.toolbar.present")}
              title={t("viewer.toolbar.present")}
              size="xs"
              variant="ghost"
              gap={1}
              px={2}
              ms={1}
              onClick={() => setPresenting(true)}
            >
              <Play size={13} />
              {t("viewer.toolbar.present")}
            </Button>
          )}
        </Box>
      )}
      <Box flex={1} position="relative" display="flex" minW={0} minH={0}>
        <Box
          ref={scrollRef}
          className="no-scrollbar"
          flex={1}
          minW={0}
          minH={0}
          overflowY="auto"
          // 滚动链止于正文:避免滚到底后把滚动传给外层 WebView,产生"整窗晃动"。
          overscrollBehavior="contain"
          onScroll={handleScroll}
          onContextMenu={onContentContextMenu}
        >
          {viewMode === "code" ? (
            // 挂 md-body 类以复用 .md-body .hljs-* 亮/暗 token 配色。
            <div className="md-body md-code-view">
              {/* 高亮层与透明 textarea 网格叠放,编辑时视觉不变、光标可输入。 */}
              <div className="md-code-editor">
                <pre ref={codePreRef} className="md-code-pre" aria-hidden={editable || undefined}>
                  <code dangerouslySetInnerHTML={{ __html: codeHtml }} />
                </pre>
                {editable && (
                  <textarea
                    ref={codeTextareaRef}
                    className="md-code-textarea"
                    value={codeSource}
                    spellCheck={false}
                    onChange={(e) => updateDraft(tab.id, e.target.value)}
                  />
                )}
              </div>
            </div>
          ) : (
            <>
              {frontmatter && Object.keys(frontmatter).length > 0 && (
                <div className="md-frontmatter">
                  {Object.entries(frontmatter)
                    .slice(0, 8)
                    .map(([key, value]) => (
                      <span key={key} className="md-frontmatter-field">
                        <span className="md-frontmatter-key">{key}</span>
                        <span className="md-frontmatter-value">
                          {Array.isArray(value) ? value.join(", ") : String(value)}
                        </span>
                      </span>
                    ))}
                </div>
              )}
              <article
                ref={articleRef}
                className="md-body"
                contentEditable={editable || undefined}
                suppressContentEditableWarning
                onMouseOver={onArticleMouseOver}
                onInput={onArticleInput}
                onKeyDown={onArticleKeyDown}
                style={{
                  // 内容宽度随窗口自适应:宽屏按边距收窄阅读栏,窄屏自动收缩左右边距保证正文可读。
                  maxWidth: "100%",
                  margin: "0 auto",
                  padding: `32px min(${contentPadding}px, max(20px, calc(50% - 280px))) 64px`,
                  fontSize,
                  ["--md-font-size" as string]: `${fontSize}px`,
                  transition: "font-size 0.2s ease, padding 0.15s ease",
                }}
                dangerouslySetInnerHTML={{ __html: html }}
              />
            </>
          )}
        </Box>
        <FloatingScrollbar targetRef={scrollRef} />
      </Box>
      {presenting && tab.path && (
        <PresentationMode
          content={previewSource}
          path={tab.path}
          onExit={() => setPresenting(false)}
        />
      )}
      {/* 选区浮动面板(MarkText 式三行网格):块级类型 + 块级结构 + 行内格式。
          三行分别是 正文/H1–H6、引用/列表/代码块/公式/表格/分割线、
          加粗/斜体/删除线/下划线/行内代码/链接/高亮/上下标/清除格式。 */}
      {selectionBar && editable && viewMode === "preview" && (
        <Box
          position="fixed"
          zIndex={60}
          style={{
            left: `${selectionBar.x}px`,
            top: `${selectionBar.y}px`,
            transform: "translateX(-50%)",
          }}
          px={1.5}
          py={1}
          borderRadius="10px"
          borderWidth="1px"
          borderColor="border.subtle"
          bg="bg.panel"
          boxShadow="lg"
          backdropFilter="blur(8px)"
          onMouseDown={(e) => e.preventDefault()}
        >
          <VStack gap={0.5} align="stretch">
            {/* 第一行:正文 / H1–H6 */}
            <HStack gap={0.5}>
              <BarTextBtn
                label="T"
                title={t("viewer.block.paragraph")}
                onClick={() => transformBlock("paragraph")}
              />
              {([1, 2, 3, 4, 5, 6] as const).map((n) => (
                <BarTextBtn
                  key={n}
                  label={`H${n}`}
                  title={t(`viewer.block.h${n}`)}
                  onClick={() => transformBlock(`h${n}` as BlockKind)}
                />
              ))}
            </HStack>
            {/* 第二行:引用 / 列表 / 代码块 / 公式块 / 表格 / 分割线 */}
            <HStack gap={0.5}>
              <BarBtn label={t("viewer.block.quote")} onClick={() => transformBlock("quote")}>
                <Quote size={14} />
              </BarBtn>
              <BarBtn label={t("viewer.block.ul")} onClick={() => transformBlock("ul")}>
                <List size={14} />
              </BarBtn>
              <BarBtn label={t("viewer.block.ol")} onClick={() => transformBlock("ol")}>
                <ListOrdered size={14} />
              </BarBtn>
              <BarBtn label={t("viewer.block.task")} onClick={() => transformBlock("task")}>
                <ListTodo size={14} />
              </BarBtn>
              <BarBtn label={t("viewer.block.code")} onClick={() => transformBlock("code")}>
                <Code size={14} />
              </BarBtn>
              <BarBtn label={t("viewer.block.math")} onClick={() => transformBlock("math")}>
                <Sigma size={14} />
              </BarBtn>
              <BarBtn label={t("viewer.block.table")} onClick={() => transformBlock("table")}>
                <Table size={14} />
              </BarBtn>
              <BarBtn label={t("viewer.block.hr")} onClick={() => transformBlock("hr")}>
                <Minus size={14} />
              </BarBtn>
            </HStack>
            {/* 第三行:行内格式 */}
            <HStack gap={0.5}>
              <BarBtn label={t("viewer.menu.bold")} onClick={() => document.execCommand("bold")}>
                <Bold size={13} />
              </BarBtn>
              <BarBtn label={t("viewer.menu.italic")} onClick={() => document.execCommand("italic")}>
                <Italic size={13} />
              </BarBtn>
              <BarBtn
                label={t("viewer.menu.strikethrough")}
                onClick={() => document.execCommand("strikeThrough")}
              >
                <Strikethrough size={13} />
              </BarBtn>
              <BarBtn label={t("viewer.menu.underline")} onClick={() => toggleInlineTag("ins")}>
                <Underline size={13} />
              </BarBtn>
              <BarBtn label={t("viewer.menu.inlineCode")} onClick={toggleInlineCodeSelection}>
                <Code2 size={13} />
              </BarBtn>
              <BarBtn label={t("viewer.menu.link")} onClick={wrapSelectionLink}>
                <Link2 size={13} />
              </BarBtn>
              <BarBtn label={t("viewer.menu.highlight")} onClick={() => toggleInlineTag("mark")}>
                <Highlighter size={13} />
              </BarBtn>
              <BarBtn label={t("viewer.menu.superscript")} onClick={() => toggleInlineTag("sup")}>
                <Superscript size={13} />
              </BarBtn>
              <BarBtn label={t("viewer.menu.subscript")} onClick={() => toggleInlineTag("sub")}>
                <Subscript size={13} />
              </BarBtn>
              <BarBtn
                label={t("viewer.menu.clearFormat")}
                onClick={() => document.execCommand("removeFormat")}
              >
                <RemoveFormatting size={13} />
              </BarBtn>
            </HStack>
          </VStack>
        </Box>
      )}
      {/* 图片拖拽手柄:视口定位在图片右下角,拖动实时调宽。 */}
      {resizeHandle && editable && viewMode === "preview" && (
        <Box
          position="fixed"
          zIndex={50}
          w="12px"
          h="12px"
          borderWidth="1.5px"
          borderColor="fg"
          bg="bg.panel"
          borderRadius="3px"
          cursor="nwse-resize"
          boxShadow="sm"
          style={{
            left: `${resizeHandle.x + resizeHandle.w - 6}px`,
            top: `${resizeHandle.y + resizeHandle.h - 6}px`,
          }}
          onMouseDown={(e) => startImageResize(e, resizeHandle)}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          entries={buildMenuEntries(menu.target)}
          onClose={() => setMenu(null)}
        />
      )}
    </Box>
  );
}
