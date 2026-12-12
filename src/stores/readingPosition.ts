import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * 每个文档的阅读位置(滚动像素),按绝对路径持久化。
 *
 * 为什么单独一个 store:标签页里的 `scrollY` 只活到应用退出,而“关掉
 * OpenMD 明天再打开同一篇文档还停在原处”需要跨会话保存。位置按路径
 * 存,和标签(会话内)解耦,同一文件从最近列表/工作区/双击打开都能恢复。
 *
 * 上限 500 条:LRU 淘汰,避免长期使用后 localStorage 无限膨胀。
 */
const MAX_POSITIONS = 500;

interface ReadingPositionState {
  positions: Record<string, number>;
  /** 记录位置(0 视为没有记忆,直接删除)。 */
  remember: (path: string, y: number) => void;
  /** 读取位置,没有记录时返回 0。 */
  recall: (path: string) => number;
  forget: (path: string) => void;
}

export const useReadingPosition = create<ReadingPositionState>()(
  persist(
    (set, get) => ({
      positions: {},
      remember: (path, y) => {
        if (!path) return;
        const value = Math.max(0, Math.round(y));
        const current = get().positions;
        // 同一位置不重复写,避免滚动过程中频繁触发持久化。
        if (value === 0 && !(path in current)) return;
        const entries = Object.entries(current).filter(([p]) => p !== path);
        const next: Record<string, number> = { ...Object.fromEntries(entries), [path]: value };
        const keys = Object.keys(next);
        // 超出上限时丢掉最早插入(最久未打开)的条目。
        if (keys.length > MAX_POSITIONS) {
          for (const key of keys.slice(0, keys.length - MAX_POSITIONS)) delete next[key];
        }
        set({ positions: next });
      },
      recall: (path) => get().positions[path] ?? 0,
      forget: (path) =>
        set((s) => {
          if (!(path in s.positions)) return s;
          const next = { ...s.positions };
          delete next[path];
          return { positions: next };
        }),
    }),
    { name: "openmd-reading-position" },
  ),
);
