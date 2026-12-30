import { describe, expect, it } from 'vitest';
import { fingerprint, invoices, recoveryCandidate, reductions, serverSchema, wizardSchema } from '../persistence/wizardIntegrity';

const server = serverSchema.parse({
  id: 'ddjj', updatedAt: '2026-09-12T10:00:00.000Z', status: 'Borrador',
  cuit: '20-34590216-4', clientName: 'Prueba', fiscalYear: 2026, currentStep: 2,
  taxParameterSetId: 'params', autoCalcInitialBalances: false,
  sales: Array.from({ length: 2706 }, (_, i) => ({
    date: '2026-01-01', invoiceNumber: String(i), netAmount: '1000.25', isExempt: false,
    saleCategory: 'Servicios', isComputable: false,
  })),
  purchases: Array.from({ length: 459 }, (_, i) => ({
    date: '2026-01-02', invoiceNumber: String(i), netAmount: '500', isExempt: false,
    expenseType: 'MateriaPrima', isDeductible: false,
  })),
  initialStock: '500', finalStock: '0', activoTotalInicio: '0', pasivoTotalInicio: '0',
  bienesNoComputablesInicio: '0', saldoAFavorAnterior: '100', quebrantosAnteriores: '0',
  fixedAssets: [], bankAccounts: [], cashHoldings: [], receivables: [], liabilities: [],
  withholdings: [], societyParticipations: [], personalAssets: [], personalLiabilities: [],
  otherJustifications: [{ concept: 'Manual', column: 1, amount: '150' }],
  axiDynamic: [], axiStaticBreakdown: { activo: { caja: { total: '50', computable: '10' } }, pasivo: {} },
  generalDeductions: {
    autonomos: '250', servicioDomestico: '0', seguroVida: '0', seguroRetiro: '0',
    gastosSepelio: '0', interesesHipoteca: '0', gastosEducativos: '0', alquilerCasaHabitacion: '0',
    deduccionLocadorLocatario: '0', donaciones: '0', medicosAsistencial: '0', honorariosMedicos: '0',
  },
  personalDeductions: { tieneConyuge: false, cantidadHijos: 1, cantidadHijosIncapacitados: 0,
    tipoDeduccionEspecial: 'Ninguna', esJubiladoOchoHaberes: false },
});
const local = { ...server, initialStock: '610', savedAt: '2026-09-12T10:02:00.000Z', baseUpdatedAt: server.updatedAt };

describe('Integridad de la DDJJ', () => {
  it('navegar por los pasos no ensucia la versión cargada', () => {
    expect(fingerprint({ ...server, currentStep: 6 })).toBe(fingerprint(server));
    expect(fingerprint(local)).not.toBe(fingerprint(server));
  });

  it('no recupera contenido parcial, ajeno, sin versión, desactualizado o con bajas', () => {
    for (const change of [
      { id: 'otra' }, { fiscalYear: 2025 }, { cuit: 'otro' }, { sales: [] }, { purchases: [] },
      { baseUpdatedAt: undefined }, { baseUpdatedAt: local.savedAt }, { savedAt: server.updatedAt },
      { bankAccounts: undefined }, { generalDeductions: {} }, { personalDeductions: null },
      { initialStock: '' }, { axiStaticBreakdown: null }, { autoCalcInitialBalances: undefined },
    ]) expect(recoveryCandidate(JSON.stringify({ ...local, ...change }), server)).toBeNull();
    expect(recoveryCandidate('{', server)).toBeNull();
  });

  it('no guarda ni recupera retenciones sin una fecha real', () => {
    const item = { taxCode: 'Ganancias', amount: '100' };
    for (const date of [undefined, '', '2026-02-30']) {
      const incomplete = { ...local, withholdings: [{ ...item, date }] };
      expect(wizardSchema.safeParse(incomplete).success).toBe(false);
      expect(recoveryCandidate(JSON.stringify(incomplete), server)).toBeNull();
    }
    expect(wizardSchema.safeParse({ ...local, withholdings: [{ ...item, date: '2026-02-28' }] }).success).toBe(true);
  });

  it('mantiene cantidades, importes y clasificaciones', () => {
    const restored = recoveryCandidate(JSON.stringify(local), server)!;
    expect(restored.sales).toHaveLength(2706);
    expect(restored.purchases).toHaveLength(459);
    expect(restored.sales.reduce((t, row) => t + Number(row.netAmount), 0)).toBe(2706676.5);
    expect(restored.purchases.reduce((t, row) => t + Number(row.netAmount), 0)).toBe(229500);
    expect(restored.sales[0]).toMatchObject({ saleCategory: 'Servicios', isComputable: false });
    expect(restored.purchases[0].isDeductible).toBe(false);
    expect(restored.initialStock).toBe('610');
    expect(server.initialStock).toBe('500');
  });

  it('exige autorización por cada baja de detalle o puesta a cero', () => {
    const next = wizardSchema.parse({ ...server, sales: [], purchases: server.purchases.slice(1),
      initialStock: '0', otherJustifications: [], axiStaticBreakdown: null,
      generalDeductions: { ...server.generalDeductions, autonomos: '0' },
      personalDeductions: { ...server.personalDeductions, cantidadHijos: 0 } });
    expect(reductions(server, next)).toEqual([
      'Ventas (2706 → 0)', 'Compras (459 → 458)', 'Justificaciones (1 → 0)', 'initialStock',
      'Deducciones generales · autonomos', 'Deducciones personales · cantidadHijos',
      'AxI · activo.caja.total', 'AxI · activo.caja.computable',
    ]);
  });

  it('del histórico solo toma comprobantes y no permite clasificaciones truncadas', () => {
    expect(Object.keys(invoices.parse(local))).toEqual(['sales', 'purchases']);
    expect(invoices.safeParse({ ...server, sales: [{ ...server.sales[0], isComputable: undefined }] }).success).toBe(false);
    expect(invoices.safeParse({ ...server, purchases: [{ ...server.purchases[0], expenseType: '' }] }).success).toBe(false);
  });
});
