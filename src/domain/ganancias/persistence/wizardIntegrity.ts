import { z } from 'zod';

const money = z.union([z.number(), z.string().refine(v => v.trim() !== '' && Number.isFinite(Number(v)))]);
const text = z.string();
const flag = z.boolean();
const invoice = { date: text.min(1), netAmount: money, isExempt: flag };
export const invoices = z.object({
  sales: z.array(z.looseObject({ ...invoice, saleCategory: text.min(1), isComputable: flag })),
  purchases: z.array(z.looseObject({ ...invoice, expenseType: text.min(1), isDeductible: flag })),
});

const balances = z.looseObject({ description: text, type: text, balanceInitial: money, balanceFinal: money });
const values = { description: text, valueInitial: money, valueFinal: money };
const categories = z.record(text, z.object({ total: money, computable: money }));

// Un PUT reemplaza el detalle completo. Nunca completar una sección ausente con [] o cero.
export const wizardSchema = invoices.extend({
  cuit: text.min(1), clientName: text.min(1), fiscalYear: z.number().int(),
  currentStep: z.number().int().min(1).max(6), taxParameterSetId: text.nullable(),
  autoCalcInitialBalances: flag,
  initialStock: money, finalStock: money, activoTotalInicio: money, pasivoTotalInicio: money,
  bienesNoComputablesInicio: money, saldoAFavorAnterior: money, quebrantosAnteriores: money,
  fixedAssets: z.array(z.looseObject({ id: text, name: text, type: text, purchaseDate: text,
    originalCost: money, usefulLife: money, yearsElapsed: money, customReexpIndex: money })),
  bankAccounts: z.array(z.looseObject({ name: text, nominalInitial: money, nominalFinal: money,
    tcInitial: money, tcFinal: money, interests: money, currency: text })),
  cashHoldings: z.array(z.looseObject({ currency: text, nominalInitial: money, nominalFinal: money, tcFinal: money })),
  receivables: z.array(balances), liabilities: z.array(balances),
  withholdings: z.array(z.looseObject({ amount: money, taxCode: text, date: z.iso.date() })),
  societyParticipations: z.array(z.looseObject({ cuit: text, denomination: text, participationPercent: money,
    societyResult: money, attributedResultOverride: z.union([money, z.literal('')]), overrideReason: text })),
  personalAssets: z.array(z.looseObject({ ...values, type: text })),
  personalLiabilities: z.array(z.looseObject(values)),
  otherJustifications: z.array(z.looseObject({ concept: text, column: z.union([z.literal(1), z.literal(2)]), amount: money })),
  axiDynamic: z.array(z.looseObject({ concept: text, type: text, amount: money, date: text })),
  axiStaticBreakdown: z.object({ activo: categories, pasivo: categories }).nullable(),
  generalDeductions: z.object({
    autonomos: money, servicioDomestico: money, seguroVida: money, seguroRetiro: money,
    gastosSepelio: money, interesesHipoteca: money, gastosEducativos: money,
    alquilerCasaHabitacion: money, deduccionLocadorLocatario: money, donaciones: money,
    medicosAsistencial: money, honorariosMedicos: money,
  }),
  personalDeductions: z.object({
    tieneConyuge: flag, cantidadHijos: z.number().int(), cantidadHijosIncapacitados: z.number().int(),
    tipoDeduccionEspecial: z.enum(['Autonomo', 'Emprendedor', 'Dependiente', 'Ninguna']), esJubiladoOchoHaberes: flag,
  }),
});

export const serverSchema = wizardSchema.extend({
  id: text.min(1), updatedAt: z.iso.datetime(), status: text.min(1),
});
export type Draft = z.infer<typeof wizardSchema>;

const lists = {
  sales: 'Ventas', purchases: 'Compras', fixedAssets: 'Bienes de uso', bankAccounts: 'Bancos',
  cashHoldings: 'Efectivo', receivables: 'Créditos', liabilities: 'Pasivos', withholdings: 'Retenciones',
  societyParticipations: 'Sociedades', personalAssets: 'Activos personales',
  personalLiabilities: 'Deudas personales', otherJustifications: 'Justificaciones', axiDynamic: 'AxI dinámico',
} as const;

export function reductions(before: Draft, after: Draft) {
  const changes: string[] = [];
  for (const key of Object.keys(lists) as (keyof typeof lists)[]) {
    const n = before[key].length;
    const m = after[key].length;
    if (m < n) changes.push(lists[key] + ' (' + n + ' → ' + m + ')');
  }
  const zeros = (a: Record<string, unknown>, b: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(a)) {
      if (value && typeof value === 'object') {
        zeros(value as Record<string, unknown>, (b[key] || {}) as Record<string, unknown>, prefix + key + '.');
      } else if ((Number(value) && !Number(b[key])) || (value !== 'Ninguna' && b[key] === 'Ninguna')) {
        changes.push(prefix + key);
      }
    }
  };
  for (const key of ['initialStock', 'finalStock', 'activoTotalInicio', 'pasivoTotalInicio',
    'bienesNoComputablesInicio', 'saldoAFavorAnterior', 'quebrantosAnteriores'] as const) {
    if (Number(before[key]) && !Number(after[key])) changes.push(key);
  }
  zeros(before.generalDeductions, after.generalDeductions, 'Deducciones generales · ');
  zeros(before.personalDeductions, after.personalDeductions, 'Deducciones personales · ');
  zeros(before.axiStaticBreakdown || {}, after.axiStaticBreakdown || {}, 'AxI · ');
  return changes;
}

// El paso es navegación, no una edición. No comparar metadatos del servidor ni marcas locales.
export function fingerprint(data: Record<string, unknown>) {
  return JSON.stringify(Object.keys(wizardSchema.shape).filter(k => k !== 'currentStep')
    .map(k => k === 'taxParameterSetId' ? data[k] || '' : data[k]));
}

export function recoveryCandidate(raw: string, server: z.infer<typeof serverSchema>) {
  try {
    const candidate = wizardSchema.extend({
      id: text, baseUpdatedAt: z.iso.datetime(), savedAt: z.iso.datetime(),
    }).parse(JSON.parse(raw));
    if (candidate.id !== server.id || candidate.cuit !== server.cuit ||
        candidate.fiscalYear !== server.fiscalYear || candidate.baseUpdatedAt !== server.updatedAt ||
        Date.parse(candidate.savedAt) <= Date.parse(server.updatedAt) ||
        reductions(server, candidate).length || fingerprint(server) === fingerprint(candidate)) return null;
    return candidate;
  } catch {
    return null;
  }
}
