'use client';

import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import type { WizardPurchase, WizardSale } from '@/domain/ganancias/presentation/wizardStateTypes';
import { formatCurrencyCents } from '@/domain/ganancias/presentation/moneyFormat';

type Scope = 'step' | 'all' | 'summary';

// La copia para papel se crea solo al imprimir. No tocar controles, filtros ni datos originales.
function prepareCopy() {
  const panel = document.querySelector<HTMLElement>('[data-wizard-panel]');
  const output = document.getElementById('wizard-paper');
  if (!panel || !output) return;
  const copy = panel.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('details').forEach(item => { item.open = true; });
  const fields = panel.querySelectorAll('input,select,textarea');
  copy.querySelectorAll('input,select,textarea').forEach((field, index) => {
    const source = fields[index];
    const value = document.createElement('span');
    if (source instanceof HTMLSelectElement) {
      value.textContent = source.selectedOptions[0]?.text || '—';
    } else if (source instanceof HTMLInputElement && ['file', 'hidden', 'search'].includes(source.type)) {
      field.remove();
      return;
    } else if (source instanceof HTMLInputElement && ['checkbox', 'radio'].includes(source.type)) {
      value.textContent = source.checked ? 'Sí' : 'No';
    } else if (source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement) {
      const raw = source.value;
      const shown = source.type === 'date' ? raw.split('-').reverse().join('/') : raw;
      value.textContent = (source.placeholder && shown ? source.placeholder + ': ' : '') + (shown || '—');
    }
    value.className = 'paper-value';
    field.replaceWith(value);
  });
  copy.querySelectorAll('button:not([aria-pressed]), svg, [data-no-paper], [hidden]').forEach(item => item.remove());
  copy.querySelectorAll('[id]').forEach(item => item.removeAttribute('id'));
  copy.querySelectorAll('th').forEach(th => {
    if (!/^eliminar$/i.test(th.textContent.trim())) return;
    const index = th.cellIndex;
    th.closest('table')?.querySelectorAll('tr').forEach(row => row.cells[index]?.remove());
  });
  output.replaceChildren(...Array.from(copy.children));
}

export function useWizardPrint(step: number) {
  const [scope, setScope] = useState<Scope | null>(null);
  useEffect(() => {
    const before = () => {
      if (document.getElementById('wizard-summary')?.dataset.selected === 'true') return;
      flushSync(() => setScope(s => s ?? 'step'));
      prepareCopy();
    };
    const after = () => {
      document.getElementById('wizard-paper')?.replaceChildren();
      setScope(null);
    };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);
  const print = (mode: Scope) => {
    flushSync(() => setScope(mode));
    window.print();
  };
  return {
    print, summary: scope === 'summary', detailed: scope === 'step' || scope === 'all',
    showStep: (n: number) => step === n || scope === 'all',
  };
}

export function PaperInvoices({ rows, sales }: { rows: (WizardSale | WizardPurchase)[]; sales: boolean }) {
  return <>
    <h3>{sales ? 'Ventas' : 'Compras'} · {rows.length} comprobantes · Todos los meses</h3>
    <table data-paper-invoices="">
      <thead><tr>
        <th style={{width: '5%'}}>N.º</th><th>Fecha</th><th>Tipo / N.º</th>
        <th style={{width: '22%'}}>{sales ? 'Cliente' : 'Proveedor'} / CUIT</th>
        <th>Neto</th><th>IVA</th><th>Total</th><th style={{width: '16%'}}>Clasificación</th>
      </tr></thead>
      <tbody>{rows.map((row, i) => (
        <tr key={i}>
          <td>{i + 1}</td><td>{row.date?.split('-').reverse().join('/')}</td>
          <td>{String(row.invoiceType || '—')}<br />{String(row.invoiceNumber || '—')}</td>
          <td>{String((sales ? row.customerName : row.vendorName) || '—')}<br />{row.counterpartyCuit}</td>
          {[row.netAmount, row.ivaAmount, row.totalAmount].map((amount, j) =>
            <td key={j} className="text-right">{amount == null || amount === '' ? '—' : formatCurrencyCents(amount)}</td>)}
          <td>{String(sales ? row.saleCategory : row.expenseType)}<br />
            {row.isExempt ? 'Exento · ' : ''}
            {sales ? row.isComputable === false ? 'No computable' : 'Computable'
              : row.isDeductible ? 'Deducible' : 'No deducible'}
            {row.importSource && <div>{row.importSource}</div>}
          </td>
        </tr>
      ))}</tbody>
    </table>
  </>;
}
