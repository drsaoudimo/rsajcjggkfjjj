import React, { useMemo, useState } from 'react';
import { FreeModelCategory, OpenRouterFreeModel } from '../types';

interface OpenRouterModelSelectorProps {
  models: OpenRouterFreeModel[];
  isLiveCatalog: boolean;
  loadingModels: boolean;
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
  onRefreshModels: () => void;
  autoFailover: boolean;
  onToggleAutoFailover: (val: boolean) => void;
  apiKey: string;
  onChangeApiKey: (key: string) => void;
  serverKeyConfigured: boolean;
}

const CATEGORY_TABS: ReadonlyArray<{ id: 'all' | FreeModelCategory; label: string }> = [
  { id: 'all', label: 'الكل' },
  { id: 'router', label: 'توجيه تلقائي' },
  { id: 'reasoning', label: 'استدلال عميق' },
  { id: 'math_code', label: 'رياضيات وبرمجة' },
  { id: 'general', label: 'سريع وعام' },
];

function formatContext(ctx: number): string {
  if (!ctx || ctx <= 0) return '32K';
  if (ctx >= 1000000) return `${(ctx / 1000000).toFixed(1).replace('.0', '')}M`;
  return `${Math.round(ctx / 1024)}K`;
}

export const OpenRouterModelSelector: React.FC<OpenRouterModelSelectorProps> = ({
  models,
  isLiveCatalog,
  loadingModels,
  selectedModelId,
  onSelectModel,
  onRefreshModels,
  autoFailover,
  onToggleAutoFailover,
  apiKey,
  onChangeApiKey,
  serverKeyConfigured,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | FreeModelCategory>('all');
  const [showKeyEditor, setShowKeyEditor] = useState(!serverKeyConfigured && !apiKey.trim());
  const [revealKey, setRevealKey] = useState(false);

  const selectedModel = useMemo(
    () =>
      models.find((m) => m.id === selectedModelId) ?? {
        id: selectedModelId,
        name: selectedModelId,
        provider: 'OpenRouter',
        contextLength: 131072,
        category: 'general' as FreeModelCategory,
        badgeAr: 'نموذج مجاني',
        descriptionAr: 'نموذج مجاني عبر OpenRouter.ai',
      },
    [models, selectedModelId]
  );

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((m) => {
      if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        m.descriptionAr.toLowerCase().includes(q)
      );
    });
  }, [models, search, categoryFilter]);

  const hasValidConnection = serverKeyConfigured || Boolean(apiKey.trim());

  return (
    <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      {/* Header Row: OpenRouter Badge + Connection Status */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]" />
          <span className="text-xs font-black text-white">مزود الاستدلال: OpenRouter.ai</span>
          <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300">
            FREE MODELS ({models.length})
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowKeyEditor((v) => !v)}
          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
            hasValidConnection
              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300 hover:bg-emerald-900/40'
              : 'bg-amber-950/40 border-amber-500/40 text-amber-300 hover:bg-amber-900/40'
          }`}
        >
          {serverKeyConfigured && !apiKey.trim()
            ? '✓ مفتاح الخادم مفعّل'
            : apiKey.trim()
            ? '✓ مفتاح OpenRouter محفوظ'
            : '⚙️ إعداد مفتاح OpenRouter'}
        </button>
      </div>

      {/* Collapsible API Key Input */}
      {showKeyEditor && (
        <div className="bg-black/60 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-300 font-bold">مفتاح OpenRouter API المجاني:</span>
            <a
              href="https://openrouter.ai/keys"
              target="_blank"
              rel="noreferrer"
              className="text-cyan-400 hover:text-cyan-300 font-mono underline"
              dir="ltr"
            >
              openrouter.ai/keys ↗
            </a>
          </div>
          <div className="flex gap-2" dir="ltr">
            <input
              type={revealKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => onChangeApiKey(e.target.value)}
              placeholder={
                serverKeyConfigured
                  ? 'Server key active (optional custom sk-or-v1-... override)'
                  : 'sk-or-v1-...'
              }
              className="flex-1 bg-slate-950 border border-slate-700/80 focus:border-cyan-500 rounded-lg px-3 py-2 text-xs font-mono text-white outline-none"
            />
            <button
              type="button"
              onClick={() => setRevealKey((v) => !v)}
              className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 font-mono"
            >
              {revealKey ? 'Hide' : 'Show'}
            </button>
            {apiKey && (
              <button
                type="button"
                onClick={() => onChangeApiKey('')}
                className="px-2.5 py-2 rounded-lg bg-red-950/50 hover:bg-red-900/50 border border-red-500/30 text-[11px] text-red-300"
              >
                مسح
              </button>
            )}
          </div>
          <p className="text-[10px] text-slate-500 leading-relaxed">
            يُحفظ المفتاح محلياً في متصفحك فقط للاتصال المباشر بجميع نماذج <span className="font-mono text-slate-300">:free</span> المجانية على OpenRouter دون أي تكلفة.
          </p>
        </div>
      )}

      {/* Active Model Selector Button */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="text-xs font-bold text-slate-400">النموذج المجاني المختار للاستدلال:</label>
          <button
            type="button"
            onClick={onRefreshModels}
            disabled={loadingModels}
            className="text-[11px] text-cyan-400 hover:text-cyan-300 disabled:opacity-40 font-bold"
          >
            {loadingModels ? 'جاري التحديث...' : isLiveCatalog ? '↻ تحديث القائمة الحية' : '↻ جلب كل النماذج المجانية'}
          </button>
        </div>

        <button
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          className="w-full text-right bg-black/70 hover:bg-black/90 border border-cyan-500/35 hover:border-cyan-400/70 rounded-xl p-3.5 transition-all flex items-center justify-between gap-3 group"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs sm:text-sm font-black text-white truncate">
                {selectedModel.name}
              </span>
              <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[10px] font-bold">
                {selectedModel.badgeAr}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-400 truncate mt-1" dir="ltr">
              {selectedModel.id} · {formatContext(selectedModel.contextLength)} ctx
            </div>
          </div>
          <span className="shrink-0 px-3 py-1.5 rounded-lg bg-cyan-600/20 border border-cyan-500/40 text-cyan-300 text-xs font-bold group-hover:bg-cyan-600 group-hover:text-white transition-all">
            {isOpen ? 'إغلاق القائمة ▲' : 'تغيير النموذج ▼'}
          </span>
        </button>
      </div>

      {/* Expandable Searchable Free Models Picker */}
      {isOpen && (
        <div className="bg-black/80 border border-slate-700/80 rounded-xl p-3.5 space-y-3 animate-fade-in">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث في جميع النماذج المجانية (DeepSeek, Qwen, Llama, Gemini, Mistral...)"
            className="w-full bg-slate-950 border border-slate-700 focus:border-cyan-500 rounded-lg px-3 py-2 text-xs text-white outline-none"
          />

          {/* Category Filter Chips */}
          <div className="flex flex-wrap gap-1.5">
            {CATEGORY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                  categoryFilter === tab.id
                    ? 'bg-cyan-600 text-white'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Scrollable Models List */}
          <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
            {filteredModels.length === 0 ? (
              <div className="text-center py-6 text-xs text-slate-500">
                لا توجد نماذج مطابقة لبحثك.
              </div>
            ) : (
              filteredModels.map((m) => {
                const isSelected = m.id === selectedModelId;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      onSelectModel(m.id);
                      setIsOpen(false);
                    }}
                    className={`w-full text-right p-3 rounded-xl border transition-all flex flex-col gap-1 ${
                      isSelected
                        ? 'bg-cyan-950/50 border-cyan-500/60 text-white'
                        : 'bg-slate-900/50 border-slate-800/80 hover:border-slate-700 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-white truncate">{m.name}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 text-[10px]">
                          {m.badgeAr}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]" dir="ltr">
                          {formatContext(m.contextLength)}
                        </span>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-400 line-clamp-2">{m.descriptionAr}</p>
                    <span className="text-[10px] font-mono text-cyan-400/80 truncate" dir="ltr">
                      {m.id}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Auto-Failover Checkbox */}
      <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer select-none">
        <span className="text-[11px] text-slate-400">
          التبديل التلقائي لنموذج مجاني بديل عند انشغال المزود (<span className="font-mono">429 Failover</span>)
        </span>
        <input
          type="checkbox"
          checked={autoFailover}
          onChange={(e) => onToggleAutoFailover(e.target.checked)}
          className="w-4 h-4 accent-cyan-500 rounded cursor-pointer"
        />
      </label>
    </div>
  );
};
