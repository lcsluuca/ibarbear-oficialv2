import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { SafeImage } from '../ui/Avatar.tsx';
import { Modal } from '../ui/Modal.tsx';
import { ConfirmDialog } from '../ui/ConfirmDialog.tsx';
import { apiRequest } from '../../lib/api.ts';
import { DEMO_IMAGES } from '../../utils/media.ts';
import { formatCurrencyBRL } from '../../utils/scheduling.ts';
import type { ProductItem, StockMovement, WorkspacePayload } from '../../types/index.ts';

interface ProdutosViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

export function ProdutosView({ workspace, onRefresh, onToast }: ProdutosViewProps) {
  const { products } = workspace;
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out'>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductItem | null>(null);
  const [stockTarget, setStockTarget] = useState<ProductItem | null>(null);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<ProductItem | null>(null);
  const [saving, setSaving] = useState(false);

  // Product form
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Finalização');
  const [description, setDescription] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [price, setPrice] = useState('59');
  const [costPrice, setCostPrice] = useState('0');
  const [barcode, setBarcode] = useState('');
  const [stockQty, setStockQty] = useState('10');
  const [minStock, setMinStock] = useState('3');
  const [showOnPublic, setShowOnPublic] = useState(true);

  // Stock adjustment form
  const [moveType, setMoveType] = useState<'in' | 'out' | 'adjustment'>('in');
  const [moveQty, setMoveQty] = useState('1');
  const [moveReason, setMoveReason] = useState('');

  const categories = useMemo(
    () => Array.from(new Set(products.map((p) => p.category))).sort(),
    [products],
  );

  const summary = useMemo(() => {
    let totalUnits = 0;
    let totalValueCents = 0;
    let lowCount = 0;
    let outCount = 0;
    for (const p of products) {
      totalUnits += p.stockQuantity;
      totalValueCents += p.stockQuantity * p.priceCents;
      if (p.stockQuantity === 0) outCount++;
      else if (p.stockQuantity <= p.minStock) lowCount++;
    }
    return { totalUnits, totalValueCents, lowCount, outCount };
  }, [products]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (stockFilter === 'out' && p.stockQuantity > 0) return false;
      if (stockFilter === 'low' && (p.stockQuantity === 0 || p.stockQuantity > p.minStock)) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.category.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [products, categoryFilter, stockFilter, search]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setCategory('Finalização');
    setDescription('');
    setPhotoUrl('');
    setPrice('59');
    setCostPrice('0');
    setBarcode('');
    setStockQty('10');
    setMinStock('3');
    setShowOnPublic(true);
    setModalOpen(true);
  };

  const openEdit = (p: ProductItem) => {
    setEditing(p);
    setName(p.name);
    setCategory(p.category);
    setDescription(p.description);
    setPhotoUrl(p.photoUrl || '');
    setPrice((p.priceCents / 100).toFixed(2));
    setCostPrice(((p.costCents || 0) / 100).toFixed(2));
    setBarcode(p.barcode || '');
    setStockQty(String(p.stockQuantity));
    setMinStock(String(p.minStock));
    setShowOnPublic(p.showOnPublic);
    setModalOpen(true);
  };

  const openStockDrawer = async (p: ProductItem) => {
    setStockTarget(p);
    setMoveType('in');
    setMoveQty('1');
    setMoveReason('');
    setMovements([]);
    try {
      const list = await apiRequest<StockMovement[]>(`/api/products/${p.id}/movements`, {
        requireAuth: true,
      });
      setMovements(list);
    } catch {
      // ignore
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const priceCents = Math.round(Number(price.replace(',', '.')) * 100);
    const costCents = Math.max(0, Math.round(Number(costPrice.replace(',', '.') || 0) * 100));
    if (name.trim().length < 2 || Number.isNaN(priceCents) || priceCents < 0) {
      onToast('error', 'Informe nome e preço válidos.');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/products/${editing.id}`, {
          method: 'PATCH',
          requireAuth: true,
          body: JSON.stringify({
            name: name.trim(),
            category: category.trim() || 'Geral',
            description: description.trim(),
            photoUrl: photoUrl.trim() || null,
            barcode: barcode.trim() || null,
            priceCents,
            costCents,
            minStock: Math.max(0, Math.round(Number(minStock))),
            showOnPublic,
          }),
        });
        onToast('success', 'Produto atualizado.');
      } else {
        await apiRequest('/api/products', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            name: name.trim(),
            category: category.trim() || 'Geral',
            description: description.trim(),
            photoUrl: photoUrl.trim() || null,
            barcode: barcode.trim() || null,
            priceCents,
            costCents,
            stockQuantity: Math.max(0, Math.round(Number(stockQty))),
            minStock: Math.max(0, Math.round(Number(minStock))),
            showOnPublic,
          }),
        });
        onToast('success', 'Produto cadastrado.');
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao salvar produto.');
    } finally {
      setSaving(false);
    }
  };

  const handleStockMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stockTarget) return;
    const qty = Math.max(0, Math.round(Number(moveQty)));
    setSaving(true);
    try {
      const updated = await apiRequest<ProductItem>(`/api/products/${stockTarget.id}/stock`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ type: moveType, quantity: qty, reason: moveReason.trim() }),
      });
      setStockTarget(updated);
      const list = await apiRequest<StockMovement[]>(`/api/products/${updated.id}/movements`, {
        requireAuth: true,
      });
      setMovements(list);
      setMoveReason('');
      await onRefresh();
      onToast('success', 'Estoque atualizado.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao movimentar estoque.');
    } finally {
      setSaving(false);
    }
  };

  const quickStep = async (p: ProductItem, type: 'in' | 'out') => {
    try {
      await apiRequest(`/api/products/${p.id}/stock`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ type, quantity: 1, reason: 'Ajuste rápido' }),
      });
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao ajustar estoque.');
    }
  };

  const togglePublic = async (p: ProductItem) => {
    try {
      await apiRequest(`/api/products/${p.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify({ showOnPublic: !p.showOnPublic }),
      });
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao atualizar vitrine.');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/products/${deleteTarget.id}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      setDeleteTarget(null);
      await onRefresh();
      onToast('success', 'Produto removido.');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Erro ao excluir.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight">
            Produtos e estoque
          </h1>
          <p className="text-sm text-[#646675] dark:text-[#9C9FB0]">
            Controle de entradas, saídas e visibilidade na vitrine pública.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-xs font-semibold whitespace-nowrap self-start sm:self-auto"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Adicionar produto
        </button>
      </div>

      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 py-5 border-y border-black/8 dark:border-white/8 tabular-nums">
        <div>
          <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">Total de unidades</p>
          <p className="mt-1 font-display text-2xl font-extrabold">{summary.totalUnits}</p>
        </div>
        <div>
          <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">Valor estimado do estoque</p>
          <p className="mt-1 font-display text-2xl font-extrabold">
            {formatCurrencyBRL(summary.totalValueCents)}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">Abaixo do mínimo</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-[#B4720A] dark:text-[#FBBF24]">
            {summary.lowCount}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">Esgotados</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-[#C9363B] dark:text-[#F87171]">
            {summary.outCount}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="h-4 w-4 text-[#646675] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            aria-label="Pesquisar produto"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar produto..."
            className="korte-input w-full rounded-xl pl-9 pr-3 py-2 text-xs"
          />
        </div>
        <select
          aria-label="Filtrar por categoria"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="korte-input rounded-xl px-3 py-2 text-xs font-medium"
        >
          <option value="all">Todas as categorias</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <div className="inline-flex items-center p-1 rounded-xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10">
          {[
            { id: 'all' as const, label: 'Todos' },
            { id: 'low' as const, label: 'Estoque baixo' },
            { id: 'out' as const, label: 'Esgotados' },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStockFilter(f.id)}
              className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                stockFilter === f.id
                  ? 'bg-[#171821] text-white dark:bg-[#5B45F6]'
                  : 'text-[#646675] dark:text-[#9C9FB0]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Product rows */}
      {filtered.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10 p-12 text-center text-sm text-[#646675] dark:text-[#9C9FB0]">
          Nenhum produto encontrado com os filtros selecionados.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-3xl bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-black/8 dark:border-white/8 text-xs text-[#646675] dark:text-[#9C9FB0]">
                <th className="py-3.5 px-5 font-medium">Produto</th>
                <th className="py-3.5 px-4 font-medium text-right">Preço</th>
                <th className="py-3.5 px-4 font-medium text-center">Estoque</th>
                <th className="py-3.5 px-4 font-medium">Vitrine</th>
                <th className="py-3.5 px-5 font-medium text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/6 dark:divide-white/6">
              {filtered.map((p) => {
                const isOut = p.stockQuantity === 0;
                const isLow = !isOut && p.stockQuantity <= p.minStock;
                return (
                  <tr key={p.id}>
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3.5">
                        <SafeImage
                          src={p.photoUrl}
                          alt={p.name}
                          fallbackLabel={p.category[0]}
                          className="h-11 w-11 rounded-xl object-cover shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{p.name}</p>
                          <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                            {p.category} · mín. {p.minStock} un.
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums">
                      {formatCurrencyBRL(p.priceCents)}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => void quickStep(p, 'out')}
                          disabled={isOut}
                          aria-label={`Remover 1 unidade de ${p.name}`}
                          className="h-7 w-7 inline-flex items-center justify-center rounded-lg bg-[#F5F6F8] dark:bg-[#1B1E2A] hover:bg-[#ECEEF2] disabled:opacity-35"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void openStockDrawer(p)}
                          className={`min-w-[68px] text-center font-mono text-xs font-bold tabular-nums hover:underline ${
                            isOut
                              ? 'text-[#C9363B] dark:text-[#F87171]'
                              : isLow
                                ? 'text-[#B4720A] dark:text-[#FBBF24]'
                                : 'text-[#171821] dark:text-white'
                          }`}
                        >
                          {p.stockQuantity} un.
                        </button>
                        <button
                          type="button"
                          onClick={() => void quickStep(p, 'in')}
                          aria-label={`Adicionar 1 unidade de ${p.name}`}
                          className="h-7 w-7 inline-flex items-center justify-center rounded-lg bg-[#F5F6F8] dark:bg-[#1B1E2A] hover:bg-[#ECEEF2]"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <button
                        type="button"
                        onClick={() => void togglePublic(p)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#646675] dark:text-[#9C9FB0] hover:text-[#171821] dark:hover:text-white"
                      >
                        {p.showOnPublic ? (
                          <>
                            <Eye className="h-3.5 w-3.5 text-[#16A875]" /> Visível
                          </>
                        ) : (
                          <>
                            <EyeOff className="h-3.5 w-3.5" /> Oculto
                          </>
                        )}
                      </button>
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openEdit(p)}
                        aria-label={`Editar ${p.name}`}
                        className="inline-flex items-center justify-center h-8 w-8 rounded-lg text-[#646675] hover:text-[#171821] hover:bg-[#F5F6F8] dark:hover:text-white dark:hover:bg-[#1B1E2A] mr-1"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(p)}
                        aria-label={`Excluir ${p.name}`}
                        className="inline-flex items-center justify-center h-8 w-8 rounded-lg text-[#646675] hover:text-[#E5484D] hover:bg-[#E5484D]/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create/Edit modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Editar produto' : 'Novo produto'}
        maxWidth="md"
      >
        <form onSubmit={handleSaveProduct} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pr-name" className="block text-xs font-medium mb-1">Nome</label>
              <input id="pr-name" required value={name} onChange={(e) => setName(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="pr-cat" className="block text-xs font-medium mb-1">Categoria</label>
              <input id="pr-cat" value={category} onChange={(e) => setCategory(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
            </div>
          </div>
          <div>
            <label htmlFor="pr-desc" className="block text-xs font-medium mb-1">Descrição</label>
            <textarea id="pr-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm resize-none" />
          </div>
          <div>
            <label htmlFor="pr-photo" className="block text-xs font-medium mb-1">URL da foto</label>
            <input id="pr-photo" value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)} placeholder="https://..." className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[#646675]">
              <button type="button" onClick={() => setPhotoUrl(DEMO_IMAGES.productCollection)} className="hover:underline">
                Usar foto de estúdio 1
              </button>
              <span>·</span>
              <button type="button" onClick={() => setPhotoUrl(DEMO_IMAGES.studioDetail)} className="hover:underline">
                Usar foto de estúdio 2
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label htmlFor="pr-price" className="block text-xs font-medium mb-1">Preço venda (R$)</label>
              <input id="pr-price" type="number" step="0.5" min={0} required value={price} onChange={(e) => setPrice(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
            </div>
            <div>
              <label htmlFor="pr-cost" className="block text-xs font-medium mb-1">Custo CMV (R$)</label>
              <input id="pr-cost" type="number" step="0.01" min={0} value={costPrice} onChange={(e) => setCostPrice(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
            </div>
            {!editing && (
              <div>
                <label htmlFor="pr-qty" className="block text-xs font-medium mb-1">Qtd. inicial</label>
                <input id="pr-qty" type="number" min={0} value={stockQty} onChange={(e) => setStockQty(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
              </div>
            )}
            <div>
              <label htmlFor="pr-min" className="block text-xs font-medium mb-1">Estoque mín.</label>
              <input id="pr-min" type="number" min={0} value={minStock} onChange={(e) => setMinStock(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
            </div>
          </div>
          <div>
            <label htmlFor="pr-barcode" className="block text-xs font-medium mb-1">Código de barras / SKU (opcional)</label>
            <input id="pr-barcode" value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="EAN / SKU para busca rápida no PDV" className="korte-input w-full rounded-xl px-3 py-2 text-sm font-mono" />
          </div>
          <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input type="checkbox" checked={showOnPublic} onChange={(e) => setShowOnPublic(e.target.checked)} className="h-4 w-4 accent-[#5B45F6]" />
            Exibir na vitrine da página pública
          </label>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-[#F5F6F8] dark:hover:bg-[#1B1E2A]">Cancelar</button>
            <button type="submit" disabled={saving} className="px-5 py-2 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold disabled:opacity-60">
              {saving ? 'Salvando...' : 'Salvar produto'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Stock Movement Drawer */}
      <Modal
        open={Boolean(stockTarget)}
        onClose={() => setStockTarget(null)}
        variant="drawer"
        title={stockTarget?.name || 'Movimentar estoque'}
        description={`Saldo atual: ${stockTarget?.stockQuantity ?? 0} unidades`}
      >
        <form onSubmit={handleStockMove} className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'in' as const, label: 'Entrada' },
              { id: 'out' as const, label: 'Saída' },
              { id: 'adjustment' as const, label: 'Definir saldo' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setMoveType(t.id)}
                className={`py-2 rounded-xl text-xs font-semibold border ${
                  moveType === t.id
                    ? 'bg-[#171821] text-white border-[#171821] dark:bg-[#5B45F6] dark:border-[#5B45F6]'
                    : 'border-black/10 dark:border-white/12'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div>
            <label htmlFor="mv-qty" className="block text-xs font-medium mb-1">
              {moveType === 'adjustment' ? 'Novo saldo' : 'Quantidade'}
            </label>
            <input id="mv-qty" type="number" min={0} required value={moveQty} onChange={(e) => setMoveQty(e.target.value)} className="korte-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums" />
          </div>
          <div>
            <label htmlFor="mv-reason" className="block text-xs font-medium mb-1">Motivo (opcional)</label>
            <input id="mv-reason" value={moveReason} onChange={(e) => setMoveReason(e.target.value)} placeholder="Ex.: Reposição de fornecedor / Venda balcão" className="korte-input w-full rounded-xl px-3.5 py-2 text-sm" />
          </div>
          <button type="submit" disabled={saving} className="w-full py-2.5 rounded-xl bg-[#5B45F6] hover:bg-[#4A34E3] text-white text-sm font-semibold disabled:opacity-60">
            Registrar movimentação
          </button>
        </form>

        <div className="mt-8 pt-6 border-t border-black/8 dark:border-white/8">
          <h3 className="font-display text-sm font-bold mb-3">Histórico recente</h3>
          {movements.length === 0 ? (
            <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">Sem movimentações registradas.</p>
          ) : (
            <div className="divide-y divide-black/6 dark:divide-white/6 text-xs">
              {movements.map((m) => (
                <div key={m.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{m.reason || m.type}</p>
                    <p className="text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                      {new Date(m.createdAt).toLocaleString('pt-BR')}
                    </p>
                  </div>
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      m.type === 'in'
                        ? 'text-[#11845B] dark:text-[#34D399]'
                        : m.type === 'out'
                          ? 'text-[#C9363B] dark:text-[#F87171]'
                          : ''
                    }`}
                  >
                    {m.type === 'in' ? `+${m.quantity}` : m.type === 'out' ? `-${m.quantity}` : `=${m.quantity}`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir produto"
        description={`Deseja remover "${deleteTarget?.name}" do catálogo e estoque?`}
        confirmLabel="Excluir"
        danger
        loading={saving}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
