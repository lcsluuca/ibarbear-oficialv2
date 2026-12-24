import { useState } from 'react';
import { ChevronDown, ChevronRight, FileSpreadsheet, FileText } from 'lucide-react';
import { formatCurrencyBRL } from '../../../utils/scheduling.ts';
import type { DreReport } from '../../../utils/erpFinance.ts';

interface DreReportsTabProps {
  dre: DreReport;
  regime: 'cash' | 'accrual';
  onChangeRegime: (regime: 'cash' | 'accrual') => void;
  startDate: string;
  endDate: string;
  onChangeDates: (start: string, end: string) => void;
  barbershopName: string;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

export function DreReportsTab({
  dre,
  regime,
  onChangeRegime,
  startDate,
  endDate,
  onChangeDates,
  barbershopName,
  onToast,
}: DreReportsTabProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'pdf' | 'xlsx' | null>(null);

  const exportPDF = async () => {
    setExporting('pdf');
    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const doc = new jsPDF();
      doc.setFontSize(15);
      doc.text(`${barbershopName} — DRE Gerencial`, 14, 18);
      doc.setFontSize(10);
      doc.text(
        `Regime: ${regime === 'accrual' ? 'Competência' : 'Caixa'} · Período: ${startDate} a ${endDate}`,
        14,
        25,
      );
      autoTable(doc, {
        startY: 32,
        head: [['Linha do DRE', 'Valor (R$)']],
        body: dre.lines.map((l) => [l.label, formatCurrencyBRL(l.amountCents)]),
        styles: { fontSize: 9.5, cellPadding: 3 },
        headStyles: { fillColor: [20, 20, 22] },
      });
      doc.save(`dre-${regime}-${startDate}-${endDate}.pdf`);
      onToast('success', 'DRE em PDF exportado.');
    } catch {
      onToast('error', 'Erro ao exportar DRE em PDF.');
    } finally {
      setExporting(null);
    }
  };

  const exportExcel = async () => {
    setExporting('xlsx');
    try {
      const { default: writeXlsxFile } = await import('write-excel-file/browser');
      const rows = [
        [
          { value: 'Linha do DRE', fontWeight: 'bold' as const },
          { value: 'Valor (R$)', fontWeight: 'bold' as const },
        ],
        ...dre.lines.map((l) => [
          { value: l.label, type: String },
          { value: Number((l.amountCents / 100).toFixed(2)), type: Number, format: '#,##0.00' },
        ]),
      ];
      await writeXlsxFile(rows, {
        sheet: 'DRE',
        columns: [{ width: 42 }, { width: 18 }],
      }).toFile(`dre-${regime}-${startDate}-${endDate}.xlsx`);
      onToast('success', 'DRE em Excel exportado.');
    } catch {
      onToast('error', 'Erro ao exportar DRE em Excel.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#646675] mb-1">Início</label>
            <input type="date" value={startDate} onChange={(e) => onChangeDates(e.target.value, endDate)} className="korte-input rounded-xl px-3 py-2 text-xs" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#646675] mb-1">Fim</label>
            <input type="date" value={endDate} onChange={(e) => onChangeDates(startDate, e.target.value)} className="korte-input rounded-xl px-3 py-2 text-xs" />
          </div>
          <div className="inline-flex rounded-xl bg-black/5 dark:bg-white/5 p-1 mt-4">
            <button
              type="button"
              onClick={() => onChangeRegime('accrual')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                regime === 'accrual' ? 'bg-white dark:bg-[#141416] shadow-xs' : 'text-[#646675]'
              }`}
            >
              Competência
            </button>
            <button
              type="button"
              onClick={() => onChangeRegime('cash')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                regime === 'cash' ? 'bg-white dark:bg-[#141416] shadow-xs' : 'text-[#646675]'
              }`}
            >
              Caixa
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void exportPDF()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold"
          >
            <FileText className="h-3.5 w-3.5" /> PDF
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void exportExcel()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> Excel
          </button>
        </div>
      </div>

      <section className="korte-surface rounded-3xl overflow-hidden">
        <div className="px-6 py-4 border-b border-black/8 dark:border-white/8">
          <h3 className="font-display text-base font-bold">
            DRE Gerencial ({regime === 'accrual' ? 'Regime de Competência' : 'Regime de Caixa'})
          </h3>
          <p className="text-xs text-[#646675] mt-0.5">
            {regime === 'accrual'
              ? 'CMV apurado pelo custo dos produtos vendidos (sem duplicar compras de estoque).'
              : 'Considera efetivamente os recebimentos liquidados e desembolsos pagos no período.'}
          </p>
        </div>

        <div className="divide-y divide-black/8 dark:divide-white/8">
          {dre.lines.map((line) => {
            const isExp = expanded === line.key;
            const canExpand = !line.isSubtotal && line.details.length > 0;
            return (
              <div key={line.key}>
                <button
                  type="button"
                  disabled={!canExpand}
                  onClick={() => setExpanded(isExp ? null : line.key)}
                  className={`w-full px-6 py-3.5 flex items-center justify-between text-left text-sm transition-colors ${
                    line.isSubtotal
                      ? 'bg-black/3 dark:bg-white/4 font-bold'
                      : canExpand
                        ? 'hover:bg-black/2 dark:hover:bg-white/3 cursor-pointer'
                        : 'cursor-default'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    {canExpand ? (
                      isExp ? <ChevronDown className="h-4 w-4 text-[#6842FF]" /> : <ChevronRight className="h-4 w-4 text-[#646675]" />
                    ) : (
                      <span className="w-4" />
                    )}
                    {line.label}
                    {canExpand && (
                      <span className="text-[11px] text-[#646675]">({line.details.length})</span>
                    )}
                  </span>
                  <span
                    className={`tabular-nums ${
                      line.amountCents < 0
                        ? 'text-[#C9363B]'
                        : line.isSubtotal && line.key === 'net_result'
                          ? 'text-[#11845B]'
                          : ''
                    }`}
                  >
                    {formatCurrencyBRL(line.amountCents)}
                  </span>
                </button>
                {isExp && line.details.length > 0 && (
                  <div className="px-10 py-3 bg-black/2 dark:bg-white/2 space-y-1.5 text-xs">
                    {line.details.map((d, i) => (
                      <div key={i} className="flex items-center justify-between gap-4">
                        <span className="text-[#646675] truncate">
                          {d.date} · {d.description} <span className="opacity-70">[{d.source}]</span>
                        </span>
                        <span className="tabular-nums font-medium shrink-0">{formatCurrencyBRL(d.amountCents)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
