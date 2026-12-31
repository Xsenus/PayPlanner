import {
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react';
import { apiService } from '../services/api';

type TableSettingsRecord<K extends string> = {
  visibleColumns: K[];
  columnOrder: K[];
  columnWidths: Partial<Record<K, number>>;
  pageSize: number;
};

type LegacyTableSettingsRecord<K extends string> = {
  visible?: Partial<Record<K, boolean>>;
  order?: K[];
  widths?: Partial<Record<K, number>>;
  pageSize?: number;
};

type TableColumnConfig<K extends string> = {
  key: K;
  defaultVisible?: boolean;
  defaultWidth?: number;
};

type UsePersistedTableSettingsOptions<K extends string> = {
  storageKey: string;
  settingsKey: string;
  columns: TableColumnConfig<K>[];
  defaultPageSize: number;
  enabled?: boolean;
  persistLocally?: boolean;
  minPageSize?: number;
  maxPageSize?: number;
  minColumnWidth?: number;
};

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function safeWrite<T>(key: string, value: T) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /** */
  }
}

function getColumnsSignature<K extends string>(columns: TableColumnConfig<K>[]): string {
  return columns
    .map((column) => `${column.key}:${column.defaultVisible === false ? '0' : '1'}:${column.defaultWidth ?? ''}`)
    .join('|');
}

export function usePersistedTableSettings<K extends string>({
  storageKey,
  settingsKey,
  columns,
  defaultPageSize,
  enabled = true,
  persistLocally = true,
  minPageSize = 5,
  maxPageSize = 100,
  minColumnWidth = 96,
}: UsePersistedTableSettingsOptions<K>) {
  const columnsSignature = getColumnsSignature(columns);
  const stableColumnsRef = useRef<{ signature: string; columns: TableColumnConfig<K>[] } | null>(null);

  if (!stableColumnsRef.current || stableColumnsRef.current.signature !== columnsSignature) {
    stableColumnsRef.current = {
      signature: columnsSignature,
      columns: columns.map(({ key, defaultVisible, defaultWidth }) => ({ key, defaultVisible, defaultWidth })),
    };
  }

  const stableColumns = stableColumnsRef.current.columns;
  const allKeys = useMemo(() => stableColumns.map((column) => column.key), [stableColumns]);
  const defaultVisibleColumns = useMemo(
    () => stableColumns.filter((column) => column.defaultVisible !== false).map((column) => column.key),
    [stableColumns],
  );
  const defaultColumnWidths = useMemo(
    () =>
      stableColumns.reduce<Partial<Record<K, number>>>((acc, column) => {
        if (typeof column.defaultWidth === 'number') {
          acc[column.key] = Math.max(minColumnWidth, column.defaultWidth);
        }
        return acc;
      }, {}),
    [stableColumns, minColumnWidth],
  );

  const normalizeSettings = useMemo(
    () =>
      (parsed?: Partial<TableSettingsRecord<K>> | null): TableSettingsRecord<K> => {
        const legacyParsed = (parsed ?? null) as (Partial<TableSettingsRecord<K>> & LegacyTableSettingsRecord<K>) | null;
        const legacyVisibleColumns = Object.entries(legacyParsed?.visible ?? {}).reduce<K[]>(
          (acc, [key, value]) => {
            if (value !== true) return acc;
            if (!allKeys.includes(key as K)) return acc;
            acc.push(key as K);
            return acc;
          },
          [],
        );

        const persistedVisibleColumns = Array.isArray(legacyParsed?.visibleColumns)
          ? legacyParsed.visibleColumns.filter((value): value is K => allKeys.includes(value as K))
          : legacyVisibleColumns;
        const rawOrder = Array.isArray(legacyParsed?.columnOrder)
          ? legacyParsed.columnOrder.filter((value): value is K => allKeys.includes(value as K))
          : Array.isArray(legacyParsed?.order)
            ? legacyParsed.order.filter((value): value is K => allKeys.includes(value as K))
            : [];
        const newDefaultVisibleColumns = rawOrder.length
          ? defaultVisibleColumns.filter((value) => !rawOrder.includes(value))
          : [];
        const visibleColumns = persistedVisibleColumns.length
          ? Array.from(new Set([...persistedVisibleColumns, ...newDefaultVisibleColumns]))
          : defaultVisibleColumns;
        const columnOrder = rawOrder.length
          ? [...rawOrder, ...allKeys.filter((value) => !rawOrder.includes(value))]
          : allKeys;
        const columnWidths = Object.entries(legacyParsed?.columnWidths ?? legacyParsed?.widths ?? {}).reduce<Partial<Record<K, number>>>(
          (acc, [key, value]) => {
            if (!allKeys.includes(key as K)) return acc;
            if (typeof value !== 'number' || Number.isNaN(value)) return acc;
            acc[key as K] = Math.max(minColumnWidth, value);
            return acc;
          },
          { ...defaultColumnWidths },
        );

        return {
          visibleColumns,
          columnOrder,
          columnWidths,
          pageSize:
            typeof legacyParsed?.pageSize === 'number'
              ? Math.max(minPageSize, Math.min(maxPageSize, legacyParsed.pageSize))
              : defaultPageSize,
        };
      },
    [
      allKeys,
      defaultColumnWidths,
      defaultPageSize,
      defaultVisibleColumns,
      maxPageSize,
      minColumnWidth,
      minPageSize,
    ],
  );

  type Settings = TableSettingsRecord<K>;
  const owner = useMemo(() => ({
    storageKey, settingsKey, enabled,
    initial: normalizeSettings(persistLocally ? safeRead<Partial<Settings> | null>(storageKey, null) : null),
  }), [enabled, normalizeSettings, persistLocally, settingsKey, storageKey]);
  const [layout, setLayout] = useState<{
    owner: typeof owner;
    base: Settings;
    edits: Partial<Settings>;
    reset?: boolean;
    status: 'loading' | 'loaded' | 'missing' | 'failed';
  }>({ owner, base: owner.initial, edits: {}, status: 'loading' });
  const [draggingColumn, setDraggingColumn] = useState<K | null>(null);
  const resizingRef = useRef<{
    columnKey: K;
    startX: number;
    startWidth: number;
  } | null>(null);
  const endResize = useRef<(() => void) | null>(null);

  // The same server key can belong to different employees. Never render or
  // persist the previous owner's data while the next read is starting.
  const current = layout.owner === owner ? layout : null;
  const { visibleColumns, columnOrder, columnWidths, pageSize } = current
    ? { ...current.base, ...current.edits } : owner.initial;
  const { setVisibleColumns, setColumnOrder, setColumnWidths, setPageSize } = useMemo(() => {
    const setter = <P extends keyof Settings>(field: P) => (update: SetStateAction<Settings[P]>) => {
      setLayout(previous => {
        if (previous.owner !== owner) return previous;
        const value = previous.edits[field] ?? previous.base[field];
        const next = typeof update === 'function' ? update(value) : update;
        if (Object.is(value, next)) return previous;
        return { ...previous, edits: { ...previous.edits, [field]: next } };
      });
    };
    return {
      setVisibleColumns: setter('visibleColumns'),
      setColumnOrder: setter('columnOrder'),
      setColumnWidths: setter('columnWidths'),
      setPageSize: setter('pageSize'),
    };
  }, [owner]);

  useEffect(() => {
    setLayout(previous => previous.owner === owner ? previous
      : { owner, base: owner.initial, edits: {}, status: 'loading' });
    setDraggingColumn(null);
    let active = true;
    const load = async () => {
      try {
        const response = await apiService.getUserSetting(owner.settingsKey);
        if (!active) return;
        const parsed = response === null ? null : JSON.parse(response.value);
        if (response !== null && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
          throw new Error('Некорректные настройки таблицы.');
        }
        // Apply only the baseline. Fields edited during the read stay local.
        const base = response === null ? owner.initial : normalizeSettings(parsed);
        setLayout(previous => {
          if (previous.owner !== owner) return previous;
          const edits = { ...previous.edits };
          if (edits.columnWidths && !previous.reset) {
            // Resizing one column copies the entire local map. Merge only the changed widths.
            const merged = { ...base.columnWidths };
            for (const key of allKeys) {
              if (edits.columnWidths[key] !== owner.initial.columnWidths[key]) merged[key] = edits.columnWidths[key];
            }
            edits.columnWidths = merged;
          }
          return { ...previous, base, edits, status: response === null ? 'missing' : 'loaded' };
        });
      } catch {
        if (active) setLayout(previous => previous.owner !== owner ? previous : { ...previous, status: 'failed' });
      }
    };
    if (owner.enabled) void load();
    return () => {
      active = false;
      endResize.current?.();
    };
  }, [owner, normalizeSettings, allKeys]);

  useEffect(() => {
    if (!current) return;
    const payload = normalizeSettings({ ...current.base, ...current.edits });
    if (persistLocally) safeWrite(owner.storageKey, payload);
    if (!owner.enabled || current.status === 'loading') return;
    // A missing record can be initialized. A failed read cannot justify a PUT.
    const edited = Object.keys(current.edits).length > 0;
    if (current.status !== 'missing' && !edited) return;
    const timer = window.setTimeout(async () => {
      try {
        if (edited) await apiService.upsertUserSetting(owner.settingsKey, JSON.stringify(payload));
        else await apiService.initializeUserSetting(owner.settingsKey, JSON.stringify(payload));
      } catch {
        // Keep the local selection. Never fall back to overwriting a concurrent initialization.
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [current, normalizeSettings, owner, persistLocally]);

  const toggleColumn = (key: K) => {
    setVisibleColumns((prev) => {
      if (prev.includes(key)) {
        const next = prev.filter((value) => value !== key);
        return next.length ? next : prev;
      }

      const next = [...prev, key];
      next.sort((a, b) => columnOrder.indexOf(a) - columnOrder.indexOf(b));
      return next;
    });
  };

  const moveColumn = (columnKey: K, direction: 'up' | 'down') => {
    setColumnOrder((prev) => {
      const index = prev.indexOf(columnKey);
      if (index < 0) return prev;
      const target = direction === 'up' ? index - 1 : index + 1;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const reorderColumns = (sourceKey: K, targetKey: K) => {
    if (sourceKey === targetKey) return;
    setColumnOrder((prev) => {
      const fromIndex = prev.indexOf(sourceKey);
      const toIndex = prev.indexOf(targetKey);
      if (fromIndex < 0 || toIndex < 0) return prev;
      const next = [...prev];
      next.splice(fromIndex, 1);
      next.splice(toIndex, 0, sourceKey);
      return next;
    });
  };

  const handleColumnDragStart = (columnKey: K, event: ReactDragEvent<HTMLElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', columnKey);
    setDraggingColumn(columnKey);
  };

  const handleColumnDragOver = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  };

  const handleColumnDrop = (targetKey: K, event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    const sourceKey = event.dataTransfer.getData('text/plain') as K;
    if (!sourceKey) return;
    reorderColumns(sourceKey, targetKey);
    setDraggingColumn(null);
  };

  const handleColumnDragEnd = () => {
    setDraggingColumn(null);
  };

  const handleResizeStart = (columnKey: K, event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    endResize.current?.();
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    resizingRef.current = {
      columnKey,
      startX: event.clientX,
      startWidth: columnWidths[columnKey] ?? defaultColumnWidths[columnKey] ?? minColumnWidth,
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!resizingRef.current) return;
      const delta = moveEvent.clientX - resizingRef.current.startX;
      const nextWidth = Math.max(minColumnWidth, resizingRef.current.startWidth + delta);
      setColumnWidths((prev) => ({
        ...prev,
        [resizingRef.current?.columnKey ?? columnKey]: nextWidth,
      }));
    };

    const handleMouseUp = () => {
      endResize.current = null;
      resizingRef.current = null;
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    endResize.current = handleMouseUp;
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const orderedVisibleColumns = useMemo(
    () => columnOrder.filter((key) => visibleColumns.includes(key)),
    [columnOrder, visibleColumns],
  );

  const getColumnWidth = useCallback((key: K) => {
    return columnWidths[key] ?? defaultColumnWidths[key] ?? minColumnWidth;
  }, [columnWidths, defaultColumnWidths, minColumnWidth]);

  const getTableWidth = useCallback(
    (extraWidth = 0, minimumWidth = 0) =>
      Math.max(
        minimumWidth,
        orderedVisibleColumns.reduce((sum, key) => sum + getColumnWidth(key), extraWidth),
      ),
    [getColumnWidth, orderedVisibleColumns],
  );

  const resetTableSettings = () => {
    const normalized = normalizeSettings(null);
    setLayout(previous => previous.owner !== owner ? previous : { ...previous, edits: normalized, reset: true });
  };

  return {
    visibleColumns,
    setVisibleColumns,
    columnOrder,
    setColumnOrder,
    columnWidths,
    setColumnWidths,
    orderedVisibleColumns,
    pageSize,
    setPageSize,
    settingsLoaded: enabled && current !== null && current.status !== 'loading',
    draggingColumn,
    toggleColumn,
    moveColumn,
    reorderColumns,
    handleColumnDragStart,
    handleColumnDragOver,
    handleColumnDrop,
    handleColumnDragEnd,
    handleResizeStart,
    getColumnWidth,
    getTableWidth,
    resetTableSettings,
  };
}
