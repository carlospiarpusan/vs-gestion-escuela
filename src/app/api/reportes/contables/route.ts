import { buildContractReferenceLikePattern, contractReferenceKeySql } from "@/lib/document-search";
import { NextResponse } from "next/server";
import {
  authorizeApiRequest,
  getStaffReadSedeScope,
  resolveEscuelaIdForRequest,
} from "@/lib/api-auth";
import { normalizeUuid } from "@/lib/dashboard-scope";
import { APP_TIME_ZONE, getTodayDateString, isValidDateOnly } from "@/lib/date-utils";
import { parseExpenseSearch } from "@/lib/expense-search";
import {
  EXAMEN_INCOME_CATEGORIES,
  MATRICULA_INCOME_CATEGORIES,
  PRACTICA_INCOME_CATEGORIES,
} from "@/lib/income-view";
import { withQueryConcurrency } from "@/lib/query-concurrency";
import { getServerDbPool } from "@/lib/server-db";

const REPORT_QUERY_CONCURRENCY = 3;
import { getServerReadCached } from "@/lib/server-read-cache";
import { buildFinanceCacheTags } from "@/lib/server-cache-tags";
import { ALLOWED_FINANCE_ROLES, buildFinanceServerCacheKey } from "@/lib/finance/server/request";
import {
  PAYABLE_BUCKET_LABELS,
  RECEIVABLE_BUCKET_LABELS,
  sumBucketTotal,
} from "@/lib/finance/aging";
import { createServerTiming } from "@/lib/server-timing";
import type { Rol } from "@/types/database";

type AllowedPerfil = {
  id: string;
  rol: Rol;
  escuela_id: string | null;
  sede_id: string | null;
  activo: boolean;
};

type ReportScope = {
  escuelaId: string | null;
  sedeId: string | null;
};

type SchoolOption = {
  id: string;
  nombre: string;
};

type SedeOption = {
  id: string;
  nombre: string;
  escuela_id: string;
};

type QueryParts = {
  values: Array<string>;
  filteredIngresosCte: string;
  filteredGastosCte: string;
  filteredObligationsCte: string;
  /** Inline SQL for unfiltered student counts (not affected by ingreso_view) */
  studentCountsSql: {
    regulares: string;
    practica: string;
    aptitud: string;
  };
};

type QueryFilters = {
  alumnoId: string | null;
  ingresoCategoria: string | null;
  ingresoEstado: string | null;
  ingresoMetodo: string | null;
  ingresoView: string | null;
  gastoCategoria: string | null;
  gastoContraparte: string | null;
  gastoEstado: string | null;
  gastoMetodo: string | null;
  gastoView: string | null;
  recurrenteOnly: boolean;
};

type ReportInclude =
  | "options"
  | "summary"
  | "breakdown"
  | "breakdown_income_lines"
  | "breakdown_expense_categories"
  | "breakdown_income_concepts"
  | "breakdown_expense_concepts"
  | "series"
  | "series_daily"
  | "series_monthly"
  | "ledger"
  | "receivables"
  | "payables"
  | "payables_summary"
  | "payables_top_proveedores"
  | "payables_top_tramitadores"
  | "contracts"
  | "contracts_summary"
  | "contracts_oldest_pending"
  | "students";

type LedgerRow = {
  id: string;
  fecha: string;
  tipo: "ingreso" | "gasto";
  categoria: string;
  concepto: string;
  monto: number;
  estado: string;
  metodo_pago: string | null;
  numero_factura: string | null;
  contraparte: string | null;
  documento: string | null;
  contrato: string | null;
};

type SummaryRow = {
  ingresos_cobrados: number | string | null;
  ingresos_pendientes: number | string | null;
  ingresos_anulados: number | string | null;
  ticket_promedio: number | string | null;
  total_ingresos: number | string | null;
  gastos_totales: number | string | null;
  total_gastos: number | string | null;
  gasto_promedio: number | string | null;
  gastos_recurrentes_total: number | string | null;
  gastos_recurrentes_count: number | string | null;
  alumnos_regulares: number | string | null;
  alumnos_practica: number | string | null;
  alumnos_aptitud: number | string | null;
};

type AggregateRow = {
  categoria?: string;
  metodo_pago?: string | null;
  concepto?: string;
  cantidad: number | string | null;
  total: number | string | null;
};

type NamedAggregateRow = {
  nombre: string | null;
  cantidad: number | string | null;
  total: number | string | null;
};

type TramitadorPortfolioRow = {
  nombre: string | null;
  movimientos: number | string | null;
  pagado: number | string | null;
  pendiente: number | string | null;
  vencido: number | string | null;
  por_vencer: number | string | null;
  ticket_promedio: number | string | null;
  ultima_fecha: string | null;
};

type AgingBucketRow = {
  bucket: string;
  cantidad: number | string | null;
  total: number | string | null;
};

type CounterpartyAggregateRow = {
  nombre: string | null;
  cantidad: number | string | null;
  total: number | string | null;
};

type PayablesSummaryRow = {
  total_pendiente: number | string | null;
  vencido: number | string | null;
  vence_pronto: number | string | null;
  al_dia: number | string | null;
};

type DailySeriesSqlRow = {
  fecha: string;
  ingresos: number | string | null;
  pendientes: number | string | null;
  gastos: number | string | null;
  balance: number | string | null;
};

type MonthlySeriesSqlRow = {
  periodo: string;
  ingresos: number | string | null;
  gastos: number | string | null;
  balance: number | string | null;
};

type ContractsSummaryRow = {
  total_esperado: number | string | null;
  total_cobrado: number | string | null;
  total_pendiente: number | string | null;
  total_recaudado_periodo: number | string | null;
  registros: number | string | null;
};

type ContractsMonthlyRow = {
  periodo: string;
  registros: number | string | null;
  valor_esperado: number | string | null;
  valor_cobrado: number | string | null;
  saldo_pendiente: number | string | null;
};

type ContractOldDebtRow = {
  nombre: string | null;
  documento: string | null;
  referencia: string | null;
  tipo_registro: string | null;
  saldo_pendiente: number | string | null;
  fecha_registro: string | null;
  fecha_referencia: string | null;
  dias_pendiente: number | string | null;
};

type StudentReportSqlRow = {
  id: string;
  nombre: string;
  dni: string;
  tipo_registro: string;
  categorias: string[] | null;
  fecha_inscripcion: string | null;
  valor_total: number | string | null;
  pago_total: number | string | null;
};

type StudentsRevenueSqlRow = {
  tipo_registro: string;
  total_ingresos: number | string | null;
  cantidad: number | string | null;
};

type ContractPendingSqlRow = {
  obligation_id: string;
  nombre: string | null;
  documento: string | null;
  referencia: string | null;
  tipo_registro: string | null;
  fecha_registro: string | null;
  fecha_referencia: string | null;
  valor_esperado: number | string | null;
  valor_cobrado: number | string | null;
  saldo_pendiente: number | string | null;
  dias_pendiente: number | string | null;
};

type LedgerCountRow = {
  total: number | string | null;
};

const DEFAULT_REPORT_INCLUDES: ReportInclude[] = [
  "options",
  "summary",
  "breakdown",
  "series",
  "ledger",
];
const ALL_REPORT_INCLUDES: ReportInclude[] = [
  "options",
  "summary",
  "breakdown",
  "breakdown_income_lines",
  "breakdown_expense_categories",
  "breakdown_income_concepts",
  "breakdown_expense_concepts",
  "series",
  "series_daily",
  "series_monthly",
  "ledger",
  "receivables",
  "payables",
  "payables_summary",
  "payables_top_proveedores",
  "payables_top_tramitadores",
  "contracts",
  "contracts_summary",
  "contracts_oldest_pending",
  "students",
];
const VEHICULAR_EXPENSE_CATEGORIES = [
  "combustible",
  "mantenimiento_vehiculo",
  "reparaciones",
  "seguros",
];
const ADMINISTRATIVE_EXPENSE_CATEGORIES = [
  "alquiler",
  "servicios",
  "material_didactico",
  "marketing",
  "impuestos",
  "suministros",
  "otros",
];
const PEOPLE_EXPENSE_CATEGORIES = ["nominas", "tramitador"];
const TRAMITADOR_EXPENSE_CATEGORY = "tramitador";
const REPORT_CACHE_TTL_MS = 120 * 1000;
const CSV_DELIMITER = ";";
const CSV_BATCH_SIZE = 1000;

function parseDateInput(value: string | null, fallback: string) {
  if (!value) return fallback;
  return isValidDateOnly(value) ? value : fallback;
}

function parseInteger(value: string | null, fallback: number, min: number, max: number) {
  if (value === null || !value.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function getCurrentMonthRange() {
  const today = getTodayDateString();
  return {
    from: `${today.slice(0, 7)}-01`,
    to: today,
  };
}

function normalizeSearch(value: string | null) {
  const normalized = value?.trim() ?? "";
  return normalized.length > 0 ? normalized : "";
}

function parseReportIncludes(value: string | null) {
  const requested = (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (requested.length === 0) {
    return new Set<ReportInclude>(DEFAULT_REPORT_INCLUDES);
  }

  const validIncludes = requested.filter((item): item is ReportInclude =>
    ALL_REPORT_INCLUDES.includes(item as ReportInclude)
  );

  return new Set<ReportInclude>(validIncludes.length > 0 ? validIncludes : DEFAULT_REPORT_INCLUDES);
}

function resolveScope(
  request: Request,
  perfil: AllowedPerfil,
  requestedSchoolId: string | null,
  requestedSedeId: string | null
): ReportScope {
  if (perfil.rol === "super_admin") {
    return {
      escuelaId: resolveEscuelaIdForRequest(request, perfil, requestedSchoolId),
      sedeId: requestedSedeId,
    };
  }

  if (perfil.rol === "admin_sede" || perfil.rol === "administrativo") {
    return {
      escuelaId: perfil.escuela_id,
      sedeId: perfil.sede_id,
    };
  }

  return {
    escuelaId: perfil.escuela_id,
    sedeId: requestedSedeId,
  };
}

function buildSqlInClause(values: string[], addValue: (value: string) => string) {
  return values.map((value) => addValue(value)).join(", ");
}

function buildQueryParts({
  scope,
  from,
  to,
  search,
  filters,
}: {
  scope: ReportScope;
  from: string;
  to: string;
  search: string;
  filters: QueryFilters;
}): QueryParts {
  const escuelaId = normalizeUuid(scope.escuelaId);
  const sedeId = normalizeUuid(scope.sedeId);
  const alumnoId = normalizeUuid(filters.alumnoId);
  const values: string[] = [];
  const ingresosWhere: string[] = [];
  const gastosWhere: string[] = [];
  const matriculasWhere: string[] = [];
  const standaloneWhere: string[] = [];
  const expenseSearch = parseExpenseSearch(search);
  let escuelaRef: string | null = null;
  let sedeRef: string | null = null;

  const addValue = (value: string) => {
    values.push(value);
    return `$${values.length}`;
  };

  if (escuelaId) {
    escuelaRef = addValue(escuelaId);
    ingresosWhere.push(`i.escuela_id = ${escuelaRef}`);
    gastosWhere.push(`g.escuela_id = ${escuelaRef}`);
    matriculasWhere.push(`m.escuela_id = ${escuelaRef}`);
    standaloneWhere.push(`a.escuela_id = ${escuelaRef}`);
  }

  if (sedeId) {
    sedeRef = addValue(sedeId);
    ingresosWhere.push(`i.sede_id = ${sedeRef}`);
    gastosWhere.push(`g.sede_id = ${sedeRef}`);
    matriculasWhere.push(`m.sede_id = ${sedeRef}`);
    standaloneWhere.push(`a.sede_id = ${sedeRef}`);
  }

  const fromRef = addValue(from);
  ingresosWhere.push(`i.fecha >= ${fromRef}`);
  gastosWhere.push(`g.fecha >= ${fromRef}`);
  matriculasWhere.push(`m.fecha_inscripcion >= ${fromRef}`);
  standaloneWhere.push(
    `coalesce(a.fecha_inscripcion, (a.created_at AT TIME ZONE '${APP_TIME_ZONE}')::date) >= ${fromRef}`
  );

  const toRef = addValue(to);
  ingresosWhere.push(`i.fecha <= ${toRef}`);
  gastosWhere.push(`g.fecha <= ${toRef}`);
  matriculasWhere.push(`m.fecha_inscripcion <= ${toRef}`);
  standaloneWhere.push(
    `coalesce(a.fecha_inscripcion, (a.created_at AT TIME ZONE '${APP_TIME_ZONE}')::date) <= ${toRef}`
  );

  if (alumnoId) {
    const ref = addValue(alumnoId);
    ingresosWhere.push(`i.alumno_id = ${ref}`);
    matriculasWhere.push(`m.alumno_id = ${ref}`);
    standaloneWhere.push(`a.id = ${ref}`);
  }

  if (filters.ingresoCategoria) {
    const ref = addValue(filters.ingresoCategoria);
    ingresosWhere.push(`i.categoria = ${ref}`);
  }

  if (filters.ingresoEstado) {
    const ref = addValue(filters.ingresoEstado);
    ingresosWhere.push(`i.estado = ${ref}`);
  }

  if (filters.ingresoMetodo) {
    const ref = addValue(filters.ingresoMetodo);
    ingresosWhere.push(`i.metodo_pago = ${ref}`);
    matriculasWhere.push(
      `EXISTS (SELECT 1 FROM ingresos i2 WHERE i2.matricula_id = m.id AND i2.metodo_pago = ${ref})`
    );
    standaloneWhere.push(
      `EXISTS (SELECT 1 FROM ingresos i2 WHERE i2.alumno_id = a.id AND i2.matricula_id IS NULL AND i2.metodo_pago = ${ref})`
    );
  }

  const buildStandaloneIncomeExists = (predicate: string) =>
    `EXISTS (
      SELECT 1
      FROM ingresos i2
      WHERE i2.alumno_id = a.id
        AND i2.matricula_id IS NULL
        AND ${predicate}
    )`;

  switch (filters.ingresoView) {
    case "matriculas":
      ingresosWhere.push(
        `i.categoria IN (${buildSqlInClause(MATRICULA_INCOME_CATEGORIES, addValue)})`
      );
      standaloneWhere.push("1 = 0");
      break;
    case "practicas":
      ingresosWhere.push(
        `i.categoria IN (${buildSqlInClause(PRACTICA_INCOME_CATEGORIES, addValue)})`
      );
      matriculasWhere.push("1 = 0");
      standaloneWhere.push(
        `(a.tipo_registro = 'practica_adicional' OR ${buildStandaloneIncomeExists(
          `i2.categoria IN (${buildSqlInClause(PRACTICA_INCOME_CATEGORIES, addValue)})`
        )})`
      );
      break;
    case "examenes":
      ingresosWhere.push(
        `i.categoria IN (${buildSqlInClause(EXAMEN_INCOME_CATEGORIES, addValue)})`
      );
      matriculasWhere.push("1 = 0");
      standaloneWhere.push(
        `(a.tipo_registro = 'aptitud_conductor' OR ${buildStandaloneIncomeExists(
          `i2.categoria IN (${buildSqlInClause(EXAMEN_INCOME_CATEGORIES, addValue)})`
        )})`
      );
      break;
    case "cobrado":
      ingresosWhere.push(`i.estado = ${addValue("cobrado")}`);
      break;
    case "pendiente":
      ingresosWhere.push(`i.estado = ${addValue("pendiente")}`);
      break;
    case "anulado":
      ingresosWhere.push(`i.estado = ${addValue("anulado")}`);
      break;
    case "with_invoice":
      ingresosWhere.push("COALESCE(NULLIF(TRIM(i.numero_factura), ''), NULL) IS NOT NULL");
      break;
    case "without_invoice":
      ingresosWhere.push("COALESCE(NULLIF(TRIM(i.numero_factura), ''), NULL) IS NULL");
      break;
    default:
      break;
  }

  if (filters.ingresoCategoria) {
    if (
      MATRICULA_INCOME_CATEGORIES.includes(
        filters.ingresoCategoria as (typeof MATRICULA_INCOME_CATEGORIES)[number]
      )
    ) {
      standaloneWhere.push("1 = 0");
    } else if (
      PRACTICA_INCOME_CATEGORIES.includes(
        filters.ingresoCategoria as (typeof PRACTICA_INCOME_CATEGORIES)[number]
      )
    ) {
      const ref = addValue(filters.ingresoCategoria);
      matriculasWhere.push("1 = 0");
      standaloneWhere.push(
        `(a.tipo_registro = 'practica_adicional' OR ${buildStandaloneIncomeExists(
          `i2.categoria = ${ref}`
        )})`
      );
    } else if (
      EXAMEN_INCOME_CATEGORIES.includes(
        filters.ingresoCategoria as (typeof EXAMEN_INCOME_CATEGORIES)[number]
      )
    ) {
      const ref = addValue(filters.ingresoCategoria);
      matriculasWhere.push("1 = 0");
      standaloneWhere.push(
        `(a.tipo_registro = 'aptitud_conductor' OR ${buildStandaloneIncomeExists(
          `i2.categoria = ${ref}`
        )})`
      );
    }
  }

  if (filters.gastoCategoria) {
    const ref = addValue(filters.gastoCategoria);
    gastosWhere.push(`g.categoria = ${ref}`);
  }

  if (filters.gastoContraparte) {
    const ref = addValue(`%${filters.gastoContraparte.trim()}%`);
    gastosWhere.push(`COALESCE(g.proveedor, '') ILIKE ${ref}`);
  }

  if (filters.gastoEstado) {
    const ref = addValue(filters.gastoEstado);
    gastosWhere.push(`g.estado_pago = ${ref}`);
  }

  if (filters.gastoMetodo) {
    const ref = addValue(filters.gastoMetodo);
    gastosWhere.push(`g.metodo_pago = ${ref}`);
  }

  if (filters.recurrenteOnly) {
    gastosWhere.push("g.recurrente = true");
  }

  switch (filters.gastoView) {
    case "vehicular":
      gastosWhere.push(
        `g.categoria IN (${buildSqlInClause(VEHICULAR_EXPENSE_CATEGORIES, addValue)})`
      );
      break;
    case "administrativo":
      gastosWhere.push(
        `g.categoria IN (${buildSqlInClause(ADMINISTRATIVE_EXPENSE_CATEGORIES, addValue)})`
      );
      break;
    case "personal":
      gastosWhere.push(`g.categoria IN (${buildSqlInClause(PEOPLE_EXPENSE_CATEGORIES, addValue)})`);
      break;
    case "tramitadores":
      gastosWhere.push(`g.categoria = ${addValue(TRAMITADOR_EXPENSE_CATEGORY)}`);
      break;
    case "with_invoice":
      gastosWhere.push("COALESCE(NULLIF(TRIM(g.numero_factura), ''), NULL) IS NOT NULL");
      break;
    case "without_invoice":
      gastosWhere.push("COALESCE(NULLIF(TRIM(g.numero_factura), ''), NULL) IS NULL");
      break;
    case "recurrente":
      gastosWhere.push("g.recurrente = true");
      break;
    default:
      break;
  }

  if (expenseSearch.freeText) {
    const ref = addValue(`%${expenseSearch.freeText}%`);
    const contractPattern = buildContractReferenceLikePattern(expenseSearch.freeText);
    const contractRef = contractPattern ? addValue(contractPattern) : null;
    const contractMatch = (column: string) =>
      contractRef ? ` OR ${contractReferenceKeySql(column)} LIKE ${contractRef}` : "";
    ingresosWhere.push(
      `(
        i.concepto ILIKE ${ref}
        OR COALESCE(i.numero_factura, '') ILIKE ${ref}
        OR COALESCE(i.notas, '') ILIKE ${ref}
        OR COALESCE(TRIM(CONCAT(a.nombre, ' ', a.apellidos)), '') ILIKE ${ref}
        OR COALESCE(a.dni, '') ILIKE ${ref}
        OR COALESCE(m.numero_contrato, '') ILIKE ${ref}${contractMatch("m.numero_contrato")}
      )`
    );
    gastosWhere.push(
      `(
        g.concepto ILIKE ${ref}
        OR COALESCE(g.proveedor, '') ILIKE ${ref}
        OR COALESCE(g.numero_factura, '') ILIKE ${ref}
        OR COALESCE(g.notas, '') ILIKE ${ref}
        OR g.categoria ILIKE ${ref}
        OR COALESCE(g.metodo_pago, '') ILIKE ${ref}
        OR g.fecha::text ILIKE ${ref}
      )`
    );
    matriculasWhere.push(
      `(
        COALESCE(NULLIF(TRIM(CONCAT(a.nombre, ' ', a.apellidos)), ''), '') ILIKE ${ref}
        OR COALESCE(a.dni, '') ILIKE ${ref}
        OR COALESCE(m.numero_contrato, '') ILIKE ${ref}${contractMatch("m.numero_contrato")}
      )`
    );
    standaloneWhere.push(
      `(
        COALESCE(NULLIF(TRIM(CONCAT(a.nombre, ' ', a.apellidos)), ''), '') ILIKE ${ref}
        OR COALESCE(a.dni, '') ILIKE ${ref}
        OR COALESCE(a.numero_contrato, '') ILIKE ${ref}${contractMatch("a.numero_contrato")}
      )`
    );
  }

  if (expenseSearch.fields.concepto) {
    const ref = addValue(`%${expenseSearch.fields.concepto}%`);
    ingresosWhere.push(`i.concepto ILIKE ${ref}`);
    gastosWhere.push(`g.concepto ILIKE ${ref}`);
  }

  if (expenseSearch.fields.factura) {
    const ref = addValue(`%${expenseSearch.fields.factura}%`);
    ingresosWhere.push(`COALESCE(i.numero_factura, '') ILIKE ${ref}`);
    gastosWhere.push(`COALESCE(g.numero_factura, '') ILIKE ${ref}`);
  }

  if (expenseSearch.fields.categoria) {
    const ref = addValue(`%${expenseSearch.fields.categoria}%`);
    ingresosWhere.push(`i.categoria ILIKE ${ref}`);
    gastosWhere.push(`g.categoria ILIKE ${ref}`);
  }

  if (expenseSearch.fields.metodo) {
    const ref = addValue(`%${expenseSearch.fields.metodo}%`);
    ingresosWhere.push(`COALESCE(i.metodo_pago, '') ILIKE ${ref}`);
    gastosWhere.push(`COALESCE(g.metodo_pago, '') ILIKE ${ref}`);
  }

  if (expenseSearch.fields.fecha) {
    const ref = addValue(`%${expenseSearch.fields.fecha}%`);
    ingresosWhere.push(`i.fecha::text ILIKE ${ref}`);
    gastosWhere.push(`g.fecha::text ILIKE ${ref}`);
  }

  if (expenseSearch.fields.notas) {
    const ref = addValue(`%${expenseSearch.fields.notas}%`);
    ingresosWhere.push(`COALESCE(i.notas, '') ILIKE ${ref}`);
    gastosWhere.push(`COALESCE(g.notas, '') ILIKE ${ref}`);
  }

  if (expenseSearch.fields.proveedor) {
    const ref = addValue(`%${expenseSearch.fields.proveedor}%`);
    gastosWhere.push(`COALESCE(g.proveedor, '') ILIKE ${ref}`);
  }

  if (expenseSearch.monto !== null) {
    const ref = addValue(String(expenseSearch.monto));
    ingresosWhere.push(`i.monto = ${ref}::numeric`);
    gastosWhere.push(`g.monto = ${ref}::numeric`);
  }

  if (expenseSearch.recurrente !== null) {
    gastosWhere.push(`g.recurrente = ${expenseSearch.recurrente ? "true" : "false"}`);
  }

  // Reuse the base scope/date placeholders so every query can share the same values array.
  const matriculaScopeWhere: string[] = [];
  const standaloneScopeWhere: string[] = [];
  if (escuelaRef) {
    matriculaScopeWhere.push(`m.escuela_id = ${escuelaRef}`);
    standaloneScopeWhere.push(`a.escuela_id = ${escuelaRef}`);
  }
  if (sedeRef) {
    matriculaScopeWhere.push(`m.sede_id = ${sedeRef}`);
    standaloneScopeWhere.push(`a.sede_id = ${sedeRef}`);
  }
  matriculaScopeWhere.push(`m.fecha_inscripcion >= ${fromRef}`);
  matriculaScopeWhere.push(`m.fecha_inscripcion <= ${toRef}`);
  standaloneScopeWhere.push(
    `coalesce(a.fecha_inscripcion, (a.created_at AT TIME ZONE '${APP_TIME_ZONE}')::date) >= ${fromRef}`
  );
  standaloneScopeWhere.push(
    `coalesce(a.fecha_inscripcion, (a.created_at AT TIME ZONE '${APP_TIME_ZONE}')::date) <= ${toRef}`
  );

  const matWhere = matriculaScopeWhere.join(" AND ");
  const staWhere = standaloneScopeWhere.join(" AND ");

  const studentCountsSql = {
    regulares: `(select count(*)::int from matriculas_alumno m where ${matWhere})`,
    practica: `(select count(*)::int from alumnos a where a.tipo_registro = 'practica_adicional' AND ${staWhere})`,
    aptitud: `(select count(*)::int from alumnos a where a.tipo_registro = 'aptitud_conductor' AND ${staWhere})`,
  };

  return {
    values,
    studentCountsSql,
    filteredIngresosCte: `
    filtered_ingresos AS (
        SELECT
          i.id,
          i.alumno_id,
          i.matricula_id,
          i.fecha,
          coalesce(i.fecha_vencimiento, i.fecha) as fecha_vencimiento,
          i.categoria,
          i.concepto,
          i.monto::numeric AS monto,
          i.estado,
          i.metodo_pago,
          i.numero_factura,
          i.created_at,
          COALESCE(NULLIF(TRIM(CONCAT(a.nombre, ' ', a.apellidos)), ''), NULL) AS contraparte,
          COALESCE(a.dni, NULL) AS documento,
          COALESCE(m.numero_contrato, NULL) AS contrato
        FROM ingresos i
        LEFT JOIN alumnos a ON a.id = i.alumno_id
        LEFT JOIN matriculas_alumno m ON m.id = i.matricula_id
        WHERE ${ingresosWhere.join(" AND ")}
      )
    `,
    filteredGastosCte: `
    filtered_gastos AS (
        SELECT
          g.id,
          g.fecha,
          coalesce(g.fecha_vencimiento, g.fecha) as fecha_vencimiento,
          g.categoria,
          g.concepto,
          g.monto::numeric AS monto,
          g.estado_pago AS estado,
          g.metodo_pago,
          g.numero_factura,
          g.recurrente,
          g.created_at,
          COALESCE(g.proveedor, NULL) AS contraparte,
          NULL::text AS documento,
          NULL::text AS contrato
        FROM gastos g
        WHERE ${gastosWhere.join(" AND ")}
      )
    `,
    filteredObligationsCte: `
    filtered_obligations AS (
        SELECT
          ('matricula:' || m.id::text) AS obligation_id,
          m.alumno_id,
          'regular'::text AS tipo_registro,
          m.fecha_inscripcion::date AS fecha_registro,
          m.numero_contrato AS referencia,
          COALESCE(NULLIF(TRIM(CONCAT(a.nombre, ' ', a.apellidos)), ''), 'Sin alumno asociado') AS nombre,
          a.dni AS documento,
          COALESCE(m.valor_total, 0)::numeric AS valor_esperado,
          COALESCE(pagos.total_cobrado, 0)::numeric AS valor_cobrado,
          GREATEST(COALESCE(m.valor_total, 0) - COALESCE(pagos.total_cobrado, 0), 0)::numeric AS saldo_pendiente,
          COALESCE(pagos.pendiente_mas_antiguo, m.fecha_inscripcion)::date AS fecha_referencia,
          COALESCE(m.categorias, '{}'::text[]) AS categorias
        FROM matriculas_alumno m
        JOIN alumnos a ON a.id = m.alumno_id
        -- Saldos mantenidos por trigger sobre ingresos (migración resumen_pagos_obligacion).
        LEFT JOIN resumen_pagos_obligacion pagos
          ON pagos.obligacion_tipo = 'matricula' AND pagos.obligacion_id = m.id
        WHERE ${matriculasWhere.join(" AND ")}

        UNION ALL

        SELECT
          ('alumno:' || a.id::text) AS obligation_id,
          a.id AS alumno_id,
          a.tipo_registro::text AS tipo_registro,
          COALESCE(a.fecha_inscripcion, (a.created_at AT TIME ZONE '${APP_TIME_ZONE}')::date) AS fecha_registro,
          a.numero_contrato AS referencia,
          COALESCE(NULLIF(TRIM(CONCAT(a.nombre, ' ', a.apellidos)), ''), 'Sin alumno asociado') AS nombre,
          a.dni AS documento,
          COALESCE(a.valor_total, 0)::numeric AS valor_esperado,
          COALESCE(pagos.total_cobrado, 0)::numeric AS valor_cobrado,
          GREATEST(COALESCE(a.valor_total, 0) - COALESCE(pagos.total_cobrado, 0), 0)::numeric AS saldo_pendiente,
          COALESCE(pagos.pendiente_mas_antiguo, COALESCE(a.fecha_inscripcion, (a.created_at AT TIME ZONE '${APP_TIME_ZONE}')::date))::date AS fecha_referencia,
          COALESCE(a.categorias, '{}'::text[]) AS categorias
        FROM alumnos a
        LEFT JOIN resumen_pagos_obligacion pagos
          ON pagos.obligacion_tipo = 'alumno' AND pagos.obligacion_id = a.id
        WHERE a.tipo_registro IN ('aptitud_conductor', 'practica_adicional')
          AND ${standaloneWhere.join(" AND ")}

        UNION ALL

        SELECT
          ('ingreso:' || fi.id::text) AS obligation_id,
          NULL::uuid AS alumno_id,
          CASE
            WHEN fi.categoria IN (${buildSqlInClause(PRACTICA_INCOME_CATEGORIES, addValue)}) THEN 'practica_adicional'
            WHEN fi.categoria IN (${buildSqlInClause(EXAMEN_INCOME_CATEGORIES, addValue)}) THEN 'aptitud_conductor'
            ELSE 'regular'
          END AS tipo_registro,
          fi.fecha::date AS fecha_registro,
          COALESCE(NULLIF(TRIM(fi.numero_factura), ''), NULLIF(TRIM(fi.concepto), ''), 'Ingreso directo') AS referencia,
          COALESCE(NULLIF(TRIM(fi.concepto), ''), 'Ingreso directo') AS nombre,
          fi.documento,
          CASE
            WHEN fi.estado = 'anulado' THEN 0::numeric
            ELSE COALESCE(fi.monto, 0)::numeric
          END AS valor_esperado,
          CASE
            WHEN fi.estado = 'cobrado' THEN COALESCE(fi.monto, 0)::numeric
            ELSE 0::numeric
          END AS valor_cobrado,
          CASE
            WHEN fi.estado = 'pendiente' THEN COALESCE(fi.monto, 0)::numeric
            ELSE 0::numeric
          END AS saldo_pendiente,
          COALESCE(fi.fecha_vencimiento, fi.fecha)::date AS fecha_referencia,
          '{}'::text[] AS categorias
        FROM filtered_ingresos fi
        WHERE fi.alumno_id IS NULL
          AND fi.matricula_id IS NULL
          AND fi.categoria IN (
            ${buildSqlInClause([...PRACTICA_INCOME_CATEGORIES, ...EXAMEN_INCOME_CATEGORIES], addValue)}
          )
      )
    `,
  };
}

function toNumber(value: unknown) {
  return Number(value || 0);
}

function formatCsvCell(value: string | number | null) {
  const text = value === null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function buildLedgerUnionSql(ledgerTipo: "ingreso" | "gasto" | null) {
  const normalizedLedgerTipo =
    ledgerTipo === "ingreso" || ledgerTipo === "gasto" ? ledgerTipo : null;
  const statements: string[] = [];

  if (normalizedLedgerTipo !== "gasto") {
    statements.push(`
      select
        id::text as id,
        fecha,
        'ingreso'::text as tipo,
        categoria,
        concepto,
        monto,
        estado,
        metodo_pago,
        numero_factura,
        contraparte,
        documento,
        contrato,
        created_at
      from filtered_ingresos
    `);
  }

  if (normalizedLedgerTipo !== "ingreso") {
    statements.push(`
      select
        id::text as id,
        fecha,
        'gasto'::text as tipo,
        categoria,
        concepto,
        monto,
        estado,
        metodo_pago,
        numero_factura,
        contraparte,
        documento,
        contrato,
        created_at
      from filtered_gastos
    `);
  }

  return statements.join("\nunion all\n");
}

function buildCsvHeaderLine() {
  return [
    "Fecha",
    "Tipo",
    "Categoría",
    "Concepto",
    "Monto",
    "Estado",
    "Método de pago",
    "Factura",
    "Contraparte",
    "Documento",
    "Contrato",
  ]
    .map(formatCsvCell)
    .join(CSV_DELIMITER);
}

function buildCsvLedgerLine(row: LedgerRow) {
  return [
    normalizeDateOnly(row.fecha),
    row.tipo === "ingreso" ? "Ingreso" : "Gasto",
    row.categoria,
    row.concepto,
    toNumber(row.monto),
    row.estado,
    row.metodo_pago,
    row.numero_factura,
    row.contraparte,
    row.documento,
    row.contrato,
  ]
    .map((value) => formatCsvCell(value as string | number | null))
    .join(CSV_DELIMITER);
}

type LedgerCursor = { fecha: string; createdAt: string; tipo: string; id: string };

/**
 * Lee el libro por lotes con paginación por cursor (keyset): cada lote continúa desde la última
 * fila del anterior en vez de saltar `offset` filas, así exportar N filas no recorre N²/lote.
 * El orden incluye tipo e id para que no se repitan ni se pierdan filas con la misma fecha.
 */
async function fetchLedgerRowsChunk({
  pool,
  parts,
  ledgerTipo,
  limit,
  after,
}: {
  pool: ReturnType<typeof getServerDbPool>;
  parts: QueryParts;
  ledgerTipo: "ingreso" | "gasto" | null;
  limit: number;
  after: LedgerCursor | null;
}) {
  // Se incluyen todos los CTE para que cada parámetro de `parts` esté referenciado; Postgres
  // no evalúa los CTE que la consulta no usa.
  const cte = `with ${parts.filteredIngresosCte}, ${parts.filteredGastosCte}, ${parts.filteredObligationsCte}`;
  const values: string[] = [...parts.values];
  const ref = (value: string) => {
    values.push(value);
    return `$${values.length}`;
  };
  const afterSql = after
    ? `where (ledger._k_fecha, ledger._k_created_at, ledger.tipo, ledger.id) < (${ref(after.fecha)}::date, ${ref(after.createdAt)}::timestamptz, ${ref(after.tipo)}::text, ${ref(after.id)}::text)`
    : "";
  const limitRef = ref(String(limit));

  return pool.query<
    LedgerRow & { created_at: string; _k_fecha_text: string; _k_created_at_text: string }
  >(
    `
      ${cte}
      select ledger.*, ledger._k_fecha::text as _k_fecha_text,
        ledger._k_created_at::text as _k_created_at_text
      from (
        select
          base.*,
          coalesce(base.fecha::date, '-infinity'::date) as _k_fecha,
          coalesce(base.created_at, '-infinity'::timestamptz) as _k_created_at
        from (
          ${buildLedgerUnionSql(ledgerTipo)}
        ) base
      ) ledger
      ${afterSql}
      order by ledger._k_fecha desc, ledger._k_created_at desc, ledger.tipo desc, ledger.id desc
      limit ${limitRef}
    `,
    values
  );
}

function normalizeDateOnly(value: unknown) {
  if (!value) return "";

  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }

  const text = String(value);
  const match = text.match(/^\d{4}-\d{2}-\d{2}/);
  if (match) return match[0];

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return text;

  return parsed.toISOString().slice(0, 10);
}

function normalizePeriod(value: unknown) {
  if (!value) return "";

  const text = String(value);
  const match = text.match(/^\d{4}-\d{2}/);
  if (match) return match[0];

  const parsed = value instanceof Date ? value : new Date(text);
  if (Number.isNaN(parsed.getTime())) return text;

  return `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, "0")}`;
}

function appendCtes(baseCte: string, ...extraCtes: string[]) {
  const base = baseCte.trim().replace(/^with\s+/i, "");
  const extras = extraCtes.map((cte) => cte.trim().replace(/,$/, "")).filter(Boolean);

  return `with ${[base, ...extras].join(",\n")}`;
}

async function getAccessibleOptions(
  pool: ReturnType<typeof getServerDbPool>,
  perfil: AllowedPerfil,
  scope: ReportScope
) {
  const schoolId = perfil.escuela_id;
  if (perfil.rol !== "super_admin" && !schoolId) {
    return { escuelas: [], sedes: [], availableYears: [] };
  }

  const yearValues: string[] = [];
  const ingresosScopeWhere: string[] = [];
  const gastosScopeWhere: string[] = [];
  const matriculasScopeWhere: string[] = [];
  const alumnosScopeWhere: string[] = [
    "a.tipo_registro IN ('practica_adicional', 'aptitud_conductor')",
  ];
  const addYearValue = (value: string) => {
    yearValues.push(value);
    return `$${yearValues.length}`;
  };

  if (scope.escuelaId) {
    const ref = addYearValue(scope.escuelaId);
    ingresosScopeWhere.push(`i.escuela_id = ${ref}`);
    gastosScopeWhere.push(`g.escuela_id = ${ref}`);
    matriculasScopeWhere.push(`m.escuela_id = ${ref}`);
    alumnosScopeWhere.push(`a.escuela_id = ${ref}`);
  }

  if (scope.sedeId) {
    const ref = addYearValue(scope.sedeId);
    ingresosScopeWhere.push(`i.sede_id = ${ref}`);
    gastosScopeWhere.push(`g.sede_id = ${ref}`);
    matriculasScopeWhere.push(`m.sede_id = ${ref}`);
    alumnosScopeWhere.push(`a.sede_id = ${ref}`);
  }

  const scopeClause = (clauses: string[]) =>
    clauses.length ? `where ${clauses.join(" and ")}` : "";

  const availableYearsPromise = pool.query<{ year: number | string | null }>(
    `
      with years as (
        select extract(year from i.fecha)::int as year
        from ingresos i
        ${scopeClause(ingresosScopeWhere)}

        union

        select extract(year from g.fecha)::int as year
        from gastos g
        ${scopeClause(gastosScopeWhere)}

        union

        select extract(year from m.fecha_inscripcion)::int as year
        from matriculas_alumno m
        ${scopeClause(matriculasScopeWhere)}

        union

        select extract(year from coalesce(a.fecha_inscripcion, (a.created_at AT TIME ZONE '${APP_TIME_ZONE}')::date))::int as year
        from alumnos a
        ${scopeClause(alumnosScopeWhere)}
      )
      select distinct year
      from years
      where year is not null
      order by year desc
      limit 8
    `,
    yearValues
  );

  if (perfil.rol === "super_admin") {
    const [schoolsRes, yearsRes, sedesRes] = await Promise.all([
      pool.query<SchoolOption>("select id, nombre from escuelas order by nombre asc"),
      availableYearsPromise,
      scope.escuelaId
        ? pool.query<SedeOption>(
            "select id, nombre, escuela_id from sedes where escuela_id = $1 order by nombre asc",
            [scope.escuelaId]
          )
        : pool.query<SedeOption>(
            "select id, nombre, escuela_id from sedes order by nombre asc limit 500"
          ),
    ]);

    return {
      escuelas: schoolsRes.rows,
      sedes: sedesRes.rows,
      availableYears: yearsRes.rows
        .map((row) => Number(row.year || 0))
        .filter((year) => Number.isFinite(year) && year > 0),
    };
  }

  const [schoolsRes, yearsRes, sedesRes] = await Promise.all([
    pool.query<SchoolOption>("select id, nombre from escuelas where id = $1", [schoolId]),
    availableYearsPromise,
    perfil.rol === "admin_sede" && perfil.sede_id
      ? pool.query<SedeOption>("select id, nombre, escuela_id from sedes where id = $1", [
          perfil.sede_id,
        ])
      : pool.query<SedeOption>(
          "select id, nombre, escuela_id from sedes where escuela_id = $1 order by nombre asc",
          [schoolId]
        ),
  ]);
  const availableYears = yearsRes.rows
    .map((row) => Number(row.year || 0))
    .filter((year) => Number.isFinite(year) && year > 0);

  return {
    escuelas: schoolsRes.rows,
    sedes: sedesRes.rows,
    availableYears,
  };
}

async function buildJsonResponse({
  pool,
  parts,
  page,
  pageSize,
  perfil,
  scope,
  from,
  to,
  includes,
  ledgerTipo,
}: {
  pool: ReturnType<typeof getServerDbPool>;
  parts: QueryParts;
  page: number;
  pageSize: number;
  perfil: AllowedPerfil;
  scope: ReportScope;
  from: string;
  to: string;
  includes: Set<ReportInclude>;
  ledgerTipo: "ingreso" | "gasto" | null;
}) {
  const cte = `with ${parts.filteredIngresosCte}, ${parts.filteredGastosCte}, ${parts.filteredObligationsCte}`;
  const dailySeriesCte = appendCtes(
    cte,
    `
      daily_ingresos as (
        select
          fecha,
          coalesce(sum(case when estado = 'cobrado' then monto else 0 end), 0) as ingresos,
          coalesce(sum(case when estado = 'pendiente' then monto else 0 end), 0) as pendientes
        from filtered_ingresos
        group by fecha
      )
    `,
    `
      daily_gastos as (
        select fecha, coalesce(sum(monto), 0) as gastos
        from filtered_gastos
        group by fecha
      )
    `
  );
  const monthlySeriesCte = appendCtes(
    cte,
    `
      monthly_ingresos as (
        select
          to_char(date_trunc('month', fecha), 'YYYY-MM') as periodo,
          coalesce(sum(case when estado = 'cobrado' then monto else 0 end), 0) as ingresos
        from filtered_ingresos
        group by 1
      )
    `,
    `
      monthly_gastos as (
        select
          to_char(date_trunc('month', fecha), 'YYYY-MM') as periodo,
          coalesce(sum(monto), 0) as gastos
        from filtered_gastos
        group by 1
      )
    `
  );
  const offset = page * pageSize;
  const limitRef = `$${parts.values.length + 1}`;
  const offsetRef = `$${parts.values.length + 2}`;
  const needsOptions = includes.has("options");
  const needsSummary = includes.has("summary");
  const needsFullBreakdown = includes.has("breakdown");
  const needsBreakdownIncomeLines = needsFullBreakdown || includes.has("breakdown_income_lines");
  const needsBreakdownExpenseCategories =
    needsFullBreakdown || includes.has("breakdown_expense_categories");
  const needsBreakdownIncomeConcepts =
    needsFullBreakdown || includes.has("breakdown_income_concepts");
  const needsBreakdownExpenseConcepts =
    needsFullBreakdown || includes.has("breakdown_expense_concepts");
  const needsSeriesDaily = includes.has("series") || includes.has("series_daily");
  const needsSeriesMonthly = includes.has("series") || includes.has("series_monthly");
  const needsLedger = includes.has("ledger");
  const needsReceivables = includes.has("receivables");
  const needsFullPayables = includes.has("payables");
  const needsPayablesSummary = needsFullPayables || includes.has("payables_summary");
  const needsPayablesTopTramitadores =
    needsFullPayables || includes.has("payables_top_tramitadores");
  const needsPayablesTopProviders = needsFullPayables || includes.has("payables_top_proveedores");
  const needsPayables =
    needsPayablesSummary || needsPayablesTopTramitadores || needsPayablesTopProviders;
  const needsFullContracts = includes.has("contracts");
  const needsContractsSummary = needsFullContracts || includes.has("contracts_summary");
  const needsContractsOldestPending =
    needsFullContracts || includes.has("contracts_oldest_pending");
  const needsContracts = needsContractsSummary || needsContractsOldestPending;
  const needsStudents = includes.has("students");

  const [
    summaryRes,
    ingresosCategoriaRes,
    ingresosLineaRes,
    gastosCategoriaRes,
    metodosRes,
    gastosMetodoRes,
    serieDiariaRes,
    serieMensualRes,
    topIngresosRes,
    topGastosRes,
    topTramitadoresGastoRes,
    topProveedoresGastoRes,
    ledgerCountRes,
    ledgerRes,
    receivablesBucketsRes,
    receivablesTopRes,
    payablesSummaryRes,
    payablesBucketsRes,
    payablesTramitadoresRes,
    payablesTopRes,
    tramitadorPortfolioRes,
    contractsSummaryRes,
    contractsMonthlyRes,
    contractsOldestRes,
    contractsPendingCountRes,
    contractsPendingRowsRes,
    contractsBucketsRes,
    contractsTopDeudoresRes,
    options,
    studentsRevenueRes,
    studentsRowsRes,
  ] = await Promise.all([
    needsSummary
      ? pool.query<SummaryRow>(
          `
            ${cte}
            select
              coalesce(sum(case when estado = 'cobrado' then monto else 0 end), 0) as ingresos_cobrados,
              coalesce(sum(case when estado = 'pendiente' then monto else 0 end), 0) as ingresos_pendientes,
              coalesce(sum(case when estado = 'anulado' then monto else 0 end), 0) as ingresos_anulados,
              coalesce(avg(case when estado = 'cobrado' then monto end), 0) as ticket_promedio,
              count(*)::int as total_ingresos,
              (select coalesce(sum(monto), 0) from filtered_gastos) as gastos_totales,
              (select count(*)::int from filtered_gastos) as total_gastos,
              (select coalesce(avg(monto), 0) from filtered_gastos) as gasto_promedio,
              (select coalesce(sum(monto), 0) from filtered_gastos where recurrente = true) as gastos_recurrentes_total,
              (select count(*)::int from filtered_gastos where recurrente = true) as gastos_recurrentes_count,
              ${parts.studentCountsSql.regulares} as alumnos_regulares,
              ${parts.studentCountsSql.practica} as alumnos_practica,
              ${parts.studentCountsSql.aptitud} as alumnos_aptitud
            from filtered_ingresos
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as SummaryRow[] }),
    needsFullBreakdown
      ? pool.query<AggregateRow>(
          `
            ${cte}
            select categoria, count(*)::int as cantidad, coalesce(sum(monto), 0) as total
            from filtered_ingresos
            group by categoria
            order by total desc, categoria asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AggregateRow[] }),
    needsBreakdownIncomeLines
      ? pool.query<NamedAggregateRow>(
          `
            ${cte}
            select
              case
                when categoria in ('matricula', 'mensualidad', 'material', 'tasas_dgt') then 'Cursos'
                when categoria = 'clase_suelta' then 'Practica adicional'
                when categoria in ('examen_teorico', 'examen_practico', 'examen_aptitud') then 'Examenes'
                else 'Otros'
              end as nombre,
              count(*)::int as cantidad,
              coalesce(sum(monto), 0) as total
            from filtered_ingresos
            group by 1
            order by total desc, nombre asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as NamedAggregateRow[] }),
    needsBreakdownExpenseCategories
      ? pool.query<AggregateRow>(
          `
            ${cte}
            select categoria, count(*)::int as cantidad, coalesce(sum(monto), 0) as total
            from filtered_gastos
            group by categoria
            order by total desc, categoria asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AggregateRow[] }),
    needsFullBreakdown
      ? pool.query<AggregateRow>(
          `
            ${cte}
            select metodo_pago, count(*)::int as cantidad, coalesce(sum(monto), 0) as total
            from filtered_ingresos
            group by metodo_pago
            order by total desc, metodo_pago asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AggregateRow[] }),
    needsFullBreakdown
      ? pool.query<AggregateRow>(
          `
            ${cte}
            select metodo_pago, count(*)::int as cantidad, coalesce(sum(monto), 0) as total
            from filtered_gastos
            group by metodo_pago
            order by total desc, metodo_pago asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AggregateRow[] }),
    needsSeriesDaily
      ? pool.query<DailySeriesSqlRow>(
          `
            ${dailySeriesCte}
            select
              coalesce(di.fecha, dg.fecha) as fecha,
              coalesce(di.ingresos, 0) as ingresos,
              coalesce(di.pendientes, 0) as pendientes,
              coalesce(dg.gastos, 0) as gastos,
              coalesce(di.ingresos, 0) - coalesce(dg.gastos, 0) as balance
            from daily_ingresos di
            full outer join daily_gastos dg on dg.fecha = di.fecha
            order by fecha desc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as DailySeriesSqlRow[] }),
    needsSeriesMonthly
      ? pool.query<MonthlySeriesSqlRow>(
          `
            ${monthlySeriesCte}
            select
              coalesce(mi.periodo, mg.periodo) as periodo,
              coalesce(mi.ingresos, 0) as ingresos,
              coalesce(mg.gastos, 0) as gastos,
              coalesce(mi.ingresos, 0) - coalesce(mg.gastos, 0) as balance
            from monthly_ingresos mi
            full outer join monthly_gastos mg on mg.periodo = mi.periodo
            order by periodo desc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as MonthlySeriesSqlRow[] }),
    needsBreakdownIncomeConcepts
      ? pool.query<AggregateRow>(
          `
            ${cte}
            select concepto, count(*)::int as cantidad, coalesce(sum(monto), 0) as total
            from filtered_ingresos
            group by concepto
            order by total desc, cantidad desc, concepto asc
            limit 8
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AggregateRow[] }),
    needsBreakdownExpenseConcepts
      ? pool.query<AggregateRow>(
          `
            ${cte}
            select concepto, count(*)::int as cantidad, coalesce(sum(monto), 0) as total
            from filtered_gastos
            group by concepto
            order by total desc, cantidad desc, concepto asc
            limit 8
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AggregateRow[] }),
    needsFullBreakdown
      ? pool.query<NamedAggregateRow>(
          `
            ${cte}
            select
              coalesce(contraparte, 'Sin tramitador') as nombre,
              count(*)::int as cantidad,
              coalesce(sum(monto), 0) as total
            from filtered_gastos
            where categoria = 'tramitador'
            group by 1
            order by total desc, cantidad desc, nombre asc
            limit 12
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as NamedAggregateRow[] }),
    needsFullBreakdown
      ? pool.query<AggregateRow>(
          `
            ${cte}
            select contraparte as concepto, count(*)::int as cantidad, coalesce(sum(monto), 0) as total
            from filtered_gastos
            where contraparte is not null and categoria != 'tramitador'
            group by contraparte
            order by total desc, cantidad desc, contraparte asc
            limit 8
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AggregateRow[] }),
    needsLedger
      ? pool.query<LedgerCountRow>(
          `
            ${cte}
            select ${
              ledgerTipo === "ingreso"
                ? "(select count(*) from filtered_ingresos)"
                : ledgerTipo === "gasto"
                  ? "(select count(*) from filtered_gastos)"
                  : "(select count(*) from filtered_ingresos) + (select count(*) from filtered_gastos)"
            } as total
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as LedgerCountRow[] }),
    needsLedger
      ? pool.query<LedgerRow & { created_at: string }>(
          `
            ${cte}
            select *
            from (
              ${buildLedgerUnionSql(ledgerTipo)}
            ) ledger
            order by fecha desc, created_at desc
            limit ${limitRef} offset ${offsetRef}
          `,
          [...parts.values, String(pageSize), String(offset)]
        )
      : Promise.resolve({ rows: [] as Array<LedgerRow & { created_at: string }> }),
    needsReceivables
      ? pool.query<AgingBucketRow>(
          `
            ${cte}
            select
              case
                when fecha_vencimiento < ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) then '${PAYABLE_BUCKET_LABELS.overdue}'
                when fecha_vencimiento <= ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) + interval '7 day' then '${PAYABLE_BUCKET_LABELS.dueSoon}'
                else '${PAYABLE_BUCKET_LABELS.current}'
              end as bucket,
              count(*)::int as cantidad,
              coalesce(sum(monto), 0) as total
            from filtered_ingresos
            where estado = 'pendiente'
            group by 1
            order by min(fecha_vencimiento) asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AgingBucketRow[] }),
    needsReceivables
      ? pool.query<CounterpartyAggregateRow>(
          `
            ${cte}
            select
              coalesce(contraparte, 'Sin alumno asociado') as nombre,
              count(*)::int as cantidad,
              coalesce(sum(monto), 0) as total
            from filtered_ingresos
            where estado = 'pendiente'
            group by 1
            order by total desc, cantidad desc, nombre asc
            limit 8
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as CounterpartyAggregateRow[] }),
    needsPayablesSummary
      ? pool.query<PayablesSummaryRow>(
          `
            ${cte}
            select
              coalesce(sum(monto), 0) as total_pendiente,
              coalesce(
                sum(case when fecha_vencimiento < ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) then monto else 0 end),
                0
              ) as vencido,
              coalesce(
                sum(
                  case
                    when fecha_vencimiento >= ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date)
                      and fecha_vencimiento <= ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) + interval '7 day'
                    then monto
                    else 0
                  end
                ),
                0
              ) as vence_pronto,
              coalesce(
                sum(
                  case
                    when fecha_vencimiento > ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) + interval '7 day' then monto
                    else 0
                  end
                ),
                0
              ) as al_dia
            from filtered_gastos
            where estado = 'pendiente'
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as PayablesSummaryRow[] }),
    needsFullPayables
      ? pool.query<AgingBucketRow>(
          `
            ${cte}
            select
              case
                when fecha_vencimiento < ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) then '${PAYABLE_BUCKET_LABELS.overdue}'
                when fecha_vencimiento <= ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) + interval '7 day' then '${PAYABLE_BUCKET_LABELS.dueSoon}'
                else '${PAYABLE_BUCKET_LABELS.current}'
              end as bucket,
              count(*)::int as cantidad,
              coalesce(sum(monto), 0) as total
            from filtered_gastos
            where estado = 'pendiente'
            group by 1
            order by min(fecha_vencimiento) asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AgingBucketRow[] }),
    needsPayablesTopTramitadores
      ? pool.query<CounterpartyAggregateRow>(
          `
            ${cte}
            select
              coalesce(contraparte, 'Sin tramitador') as nombre,
              count(*)::int as cantidad,
              coalesce(sum(monto), 0) as total
            from filtered_gastos
            where estado = 'pendiente' and categoria = 'tramitador'
            group by 1
            order by total desc, cantidad desc, nombre asc
            limit 12
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as CounterpartyAggregateRow[] }),
    needsPayablesTopProviders
      ? pool.query<CounterpartyAggregateRow>(
          `
            ${cte}
            select
              coalesce(contraparte, 'Sin proveedor') as nombre,
              count(*)::int as cantidad,
              coalesce(sum(monto), 0) as total
            from filtered_gastos
            where estado = 'pendiente'
            group by 1
            order by total desc, cantidad desc, nombre asc
            limit 8
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as CounterpartyAggregateRow[] }),
    needsFullBreakdown
      ? pool.query<TramitadorPortfolioRow>(
          `
            ${cte}
            select
              coalesce(contraparte, 'Sin tramitador') as nombre,
              count(*)::int as movimientos,
              coalesce(sum(case when estado = 'pagado' then monto else 0 end), 0) as pagado,
              coalesce(sum(case when estado = 'pendiente' then monto else 0 end), 0) as pendiente,
              coalesce(
                sum(
                  case
                    when estado = 'pendiente' and fecha_vencimiento < ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) then monto
                    else 0
                  end
                ),
                0
              ) as vencido,
              coalesce(
                sum(
                  case
                    when estado = 'pendiente'
                      and fecha_vencimiento >= ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date)
                      and fecha_vencimiento <= ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) + interval '7 day'
                    then monto
                    else 0
                  end
                ),
                0
              ) as por_vencer,
              coalesce(avg(monto), 0) as ticket_promedio,
              max(fecha)::date as ultima_fecha
            from filtered_gastos
            where categoria = 'tramitador'
            group by 1
            order by pendiente desc, pagado desc, movimientos desc, nombre asc
            limit 12
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as TramitadorPortfolioRow[] }),
    needsContractsSummary
      ? pool.query<ContractsSummaryRow>(
          `
            ${cte}
            select
              count(*)::int as registros,
              coalesce(sum(valor_esperado), 0) as total_esperado,
              coalesce(sum(valor_cobrado), 0) as total_cobrado,
              coalesce(sum(saldo_pendiente), 0) as total_pendiente,
              (
                select coalesce(sum(monto), 0)
                from filtered_ingresos
                where estado = 'cobrado'
              ) as total_recaudado_periodo
            from filtered_obligations
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as ContractsSummaryRow[] }),
    needsFullContracts
      ? pool.query<ContractsMonthlyRow>(
          `
            ${cte}
            select
              to_char(date_trunc('month', fecha_registro), 'YYYY-MM') as periodo,
              count(*)::int as registros,
              coalesce(sum(valor_esperado), 0) as valor_esperado,
              coalesce(sum(valor_cobrado), 0) as valor_cobrado,
              coalesce(sum(saldo_pendiente), 0) as saldo_pendiente
            from filtered_obligations
            group by 1
            order by periodo desc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as ContractsMonthlyRow[] }),
    needsContractsOldestPending
      ? pool.query<ContractOldDebtRow>(
          `
            ${cte}
            select
              nombre,
              documento,
              referencia,
              tipo_registro,
              saldo_pendiente,
              fecha_registro,
              fecha_referencia,
              greatest((((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) - fecha_referencia::date), 0)::int as dias_pendiente
            from filtered_obligations
            where saldo_pendiente > 0
            order by dias_pendiente desc, saldo_pendiente desc, fecha_referencia asc
            limit 12
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as ContractOldDebtRow[] }),
    needsFullContracts
      ? pool.query<LedgerCountRow>(
          `
            ${cte}
            select count(*)::int as total
            from filtered_obligations
            where saldo_pendiente > 0
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as LedgerCountRow[] }),
    needsFullContracts
      ? pool.query<ContractPendingSqlRow>(
          `
            ${cte}
            select
              obligation_id,
              nombre,
              documento,
              referencia,
              tipo_registro,
              fecha_registro,
              fecha_referencia,
              valor_esperado,
              valor_cobrado,
              saldo_pendiente,
              greatest((((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) - fecha_referencia::date), 0)::int as dias_pendiente
            from filtered_obligations
            where saldo_pendiente > 0
            order by dias_pendiente desc, saldo_pendiente desc, fecha_referencia asc
            limit ${limitRef} offset ${offsetRef}
          `,
          [...parts.values, String(pageSize), String(offset)]
        )
      : Promise.resolve({ rows: [] as ContractPendingSqlRow[] }),
    needsFullContracts
      ? pool.query<AgingBucketRow>(
          `
            ${cte}
            select
              case
                when fecha_referencia < ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) - interval '60 day' then '${RECEIVABLE_BUCKET_LABELS.overdueCritical}'
                when fecha_referencia < ((now() AT TIME ZONE '${APP_TIME_ZONE}')::date) - interval '30 day' then '${RECEIVABLE_BUCKET_LABELS.overdueMedium}'
                else '${RECEIVABLE_BUCKET_LABELS.current}'
              end as bucket,
              count(*)::int as cantidad,
              coalesce(sum(saldo_pendiente), 0) as total
            from filtered_obligations
            where saldo_pendiente > 0
            group by 1
            order by min(fecha_referencia) asc
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as AgingBucketRow[] }),
    needsFullContracts
      ? pool.query<CounterpartyAggregateRow>(
          `
            ${cte}
            select
              nombre,
              count(*)::int as cantidad,
              coalesce(sum(saldo_pendiente), 0) as total
            from filtered_obligations
            where saldo_pendiente > 0
            group by 1
            order by total desc, cantidad desc, nombre asc
            limit 8
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as CounterpartyAggregateRow[] }),
    needsOptions
      ? getAccessibleOptions(pool, perfil, scope)
      : Promise.resolve({ escuelas: [], sedes: [], availableYears: [] }),
    needsStudents
      ? pool.query<StudentsRevenueSqlRow>(
          `
            ${cte}
            select
              tipo_registro,
              count(*)::int as cantidad,
              coalesce(sum(valor_cobrado), 0) as total_ingresos
            from filtered_obligations
            group by 1
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as StudentsRevenueSqlRow[] }),
    needsStudents
      ? pool.query<StudentReportSqlRow>(
          `
            ${cte}
            select
              obligation_id as id,
              nombre,
              documento as dni,
              tipo_registro,
              categorias,
              fecha_registro as fecha_inscripcion,
              valor_esperado as valor_total,
              valor_cobrado as pago_total
            from filtered_obligations
            order by fecha_registro desc, nombre asc
            limit 100
          `,
          parts.values
        )
      : Promise.resolve({ rows: [] as StudentReportSqlRow[] }),
  ]);

  const studentsRevenueRows = (studentsRevenueRes as { rows: StudentsRevenueSqlRow[] }).rows;
  const studentsDetailRows = (studentsRowsRes as { rows: StudentReportSqlRow[] }).rows;

  const summaryRow = summaryRes.rows[0] ?? {};
  const ingresosCobrados = toNumber(summaryRow.ingresos_cobrados);
  const gastosTotales = toNumber(summaryRow.gastos_totales);
  const balanceNeto = ingresosCobrados - gastosTotales;
  const contractsSummaryRow =
    (contractsSummaryRes as { rows: ContractsSummaryRow[] }).rows[0] ?? {};
  const payablesSummaryRow = (payablesSummaryRes as { rows: PayablesSummaryRow[] }).rows[0] ?? {};

  return {
    generatedAt: new Date().toISOString(),
    filters: {
      from,
      to,
      page,
      pageSize,
      scope,
    },
    options,
    summary: {
      ingresosCobrados,
      ingresosPendientes: toNumber(summaryRow.ingresos_pendientes),
      ingresosAnulados: toNumber(summaryRow.ingresos_anulados),
      gastosTotales,
      balanceNeto,
      margenPorcentaje: ingresosCobrados > 0 ? (balanceNeto / ingresosCobrados) * 100 : 0,
      ticketPromedio: toNumber(summaryRow.ticket_promedio),
      gastoPromedio: toNumber(summaryRow.gasto_promedio),
      gastosRecurrentesTotal: toNumber(summaryRow.gastos_recurrentes_total),
      gastosRecurrentesCount: Number(summaryRow.gastos_recurrentes_count || 0),
      cobranzaPorcentaje:
        ingresosCobrados + toNumber(summaryRow.ingresos_pendientes) > 0
          ? (ingresosCobrados / (ingresosCobrados + toNumber(summaryRow.ingresos_pendientes))) * 100
          : 0,
      totalIngresos: Number(summaryRow.total_ingresos || 0),
      totalGastos: Number(summaryRow.total_gastos || 0),
      totalMovimientos:
        Number(summaryRow.total_ingresos || 0) + Number(summaryRow.total_gastos || 0),
      alumnosNuevosRegulares: Number(summaryRow.alumnos_regulares || 0),
      alumnosNuevosPractica: Number(summaryRow.alumnos_practica || 0),
      alumnosNuevosAptitud: Number(summaryRow.alumnos_aptitud || 0),
    },
    breakdown: {
      ingresosPorCategoria: needsFullBreakdown
        ? ingresosCategoriaRes.rows.map((row: AggregateRow) => ({
            categoria: row.categoria,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      ingresosPorLinea: needsBreakdownIncomeLines
        ? ingresosLineaRes.rows.map((row: NamedAggregateRow) => ({
            nombre: row.nombre || "Otros",
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      gastosPorCategoria: needsBreakdownExpenseCategories
        ? gastosCategoriaRes.rows.map((row: AggregateRow) => ({
            categoria: row.categoria,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      ingresosPorMetodo: needsFullBreakdown
        ? metodosRes.rows.map((row: AggregateRow) => ({
            metodo_pago: row.metodo_pago,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      gastosPorMetodo: needsFullBreakdown
        ? gastosMetodoRes.rows.map((row: AggregateRow) => ({
            metodo_pago: row.metodo_pago,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      topConceptosIngreso: needsBreakdownIncomeConcepts
        ? topIngresosRes.rows.map((row: AggregateRow) => ({
            concepto: row.concepto,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      topConceptosGasto: needsBreakdownExpenseConcepts
        ? topGastosRes.rows.map((row: AggregateRow) => ({
            concepto: row.concepto,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      topTramitadoresGasto: needsFullBreakdown
        ? topTramitadoresGastoRes.rows.map((row: NamedAggregateRow) => ({
            nombre: row.nombre || "Sin tramitador",
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
      tramitadorPortfolio: needsFullBreakdown
        ? tramitadorPortfolioRes.rows.map((row: TramitadorPortfolioRow) => ({
            nombre: row.nombre || "Sin tramitador",
            movimientos: Number(row.movimientos || 0),
            pagado: toNumber(row.pagado),
            pendiente: toNumber(row.pendiente),
            vencido: toNumber(row.vencido),
            porVencer: toNumber(row.por_vencer),
            ticketPromedio: toNumber(row.ticket_promedio),
            ultimaFecha: normalizeDateOnly(row.ultima_fecha),
          }))
        : [],
      topProveedoresGasto: needsFullBreakdown
        ? topProveedoresGastoRes.rows.map((row: AggregateRow) => ({
            concepto: row.concepto,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          }))
        : [],
    },
    series: {
      diaria: needsSeriesDaily
        ? serieDiariaRes.rows.map((row: DailySeriesSqlRow) => ({
            fecha: normalizeDateOnly(row.fecha),
            ingresos: toNumber(row.ingresos),
            pendientes: toNumber(row.pendientes),
            gastos: toNumber(row.gastos),
            balance: toNumber(row.balance),
          }))
        : [],
      mensual: needsSeriesMonthly
        ? serieMensualRes.rows.map((row: MonthlySeriesSqlRow) => ({
            periodo: normalizePeriod(row.periodo),
            ingresos: toNumber(row.ingresos),
            gastos: toNumber(row.gastos),
            balance: toNumber(row.balance),
          }))
        : [],
    },
    ledger: {
      totalCount: needsLedger ? Number(ledgerCountRes.rows[0]?.total || 0) : 0,
      rows: needsLedger
        ? (ledgerRes.rows.map((row: LedgerRow & { created_at: string }) => ({
            ...row,
            fecha: normalizeDateOnly(row.fecha),
            monto: toNumber(row.monto),
          })) as LedgerRow[])
        : [],
    },
    receivables: needsReceivables
      ? {
          totalPendiente: receivablesBucketsRes.rows.reduce(
            (sum, row) => sum + toNumber(row.total),
            0
          ),
          vencido: sumBucketTotal(
            receivablesBucketsRes.rows,
            RECEIVABLE_BUCKET_LABELS.overdueCritical
          ),
          vencePronto: sumBucketTotal(
            receivablesBucketsRes.rows,
            RECEIVABLE_BUCKET_LABELS.overdueMedium
          ),
          alDia: sumBucketTotal(receivablesBucketsRes.rows, RECEIVABLE_BUCKET_LABELS.current),
          buckets: receivablesBucketsRes.rows.map((row: AgingBucketRow) => ({
            bucket: row.bucket,
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          })),
          topDeudores: receivablesTopRes.rows.map((row: CounterpartyAggregateRow) => ({
            nombre: row.nombre || "Sin alumno asociado",
            cantidad: Number(row.cantidad || 0),
            total: toNumber(row.total),
          })),
        }
      : undefined,
    payables: needsPayables
      ? {
          totalPendiente: needsPayablesSummary ? toNumber(payablesSummaryRow.total_pendiente) : 0,
          vencido: needsPayablesSummary ? toNumber(payablesSummaryRow.vencido) : 0,
          vencePronto: needsPayablesSummary ? toNumber(payablesSummaryRow.vence_pronto) : 0,
          alDia: needsPayablesSummary ? toNumber(payablesSummaryRow.al_dia) : 0,
          buckets: needsFullPayables
            ? payablesBucketsRes.rows.map((row: AgingBucketRow) => ({
                bucket: row.bucket,
                cantidad: Number(row.cantidad || 0),
                total: toNumber(row.total),
              }))
            : [],
          topProveedores: needsPayablesTopProviders
            ? payablesTopRes.rows.map((row: CounterpartyAggregateRow) => ({
                nombre: row.nombre || "Sin proveedor",
                cantidad: Number(row.cantidad || 0),
                total: toNumber(row.total),
              }))
            : [],
          topTramitadores: needsPayablesTopTramitadores
            ? payablesTramitadoresRes.rows.map((row: CounterpartyAggregateRow) => ({
                nombre: row.nombre || "Sin tramitador",
                cantidad: Number(row.cantidad || 0),
                total: toNumber(row.total),
              }))
            : [],
        }
      : undefined,
    contracts: needsContracts
      ? {
          registros: Number(contractsSummaryRow.registros || 0),
          totalEsperado: toNumber(contractsSummaryRow.total_esperado),
          totalCobrado: toNumber(contractsSummaryRow.total_cobrado),
          totalPendiente: toNumber(contractsSummaryRow.total_pendiente),
          totalRecaudadoPeriodo: toNumber(contractsSummaryRow.total_recaudado_periodo),
          buckets: needsFullContracts
            ? contractsBucketsRes.rows.map((row: AgingBucketRow) => ({
                bucket: row.bucket,
                cantidad: Number(row.cantidad || 0),
                total: toNumber(row.total),
              }))
            : [],
          topDeudores: needsFullContracts
            ? contractsTopDeudoresRes.rows.map((row: CounterpartyAggregateRow) => ({
                nombre: row.nombre || "Sin alumno asociado",
                cantidad: Number(row.cantidad || 0),
                total: toNumber(row.total),
              }))
            : [],
          monthly: needsFullContracts
            ? contractsMonthlyRes.rows.map((row: ContractsMonthlyRow) => ({
                periodo: normalizePeriod(row.periodo),
                registros: Number(row.registros || 0),
                valorEsperado: toNumber(row.valor_esperado),
                valorCobrado: toNumber(row.valor_cobrado),
                saldoPendiente: toNumber(row.saldo_pendiente),
              }))
            : [],
          oldestPending: needsContractsOldestPending
            ? contractsOldestRes.rows.map((row: ContractOldDebtRow) => ({
                nombre: row.nombre || "Sin alumno asociado",
                documento: row.documento || null,
                referencia: row.referencia || null,
                tipoRegistro: row.tipo_registro || null,
                saldoPendiente: toNumber(row.saldo_pendiente),
                fechaRegistro: normalizeDateOnly(row.fecha_registro),
                fechaReferencia: normalizeDateOnly(row.fecha_referencia),
                diasPendiente: Number(row.dias_pendiente || 0),
              }))
            : [],
          pendingCount: needsFullContracts
            ? Number(contractsPendingCountRes.rows[0]?.total || 0)
            : 0,
          pendingRows: needsFullContracts
            ? contractsPendingRowsRes.rows.map((row: ContractPendingSqlRow) => ({
                obligationId: row.obligation_id,
                nombre: row.nombre || "Sin alumno asociado",
                documento: row.documento || null,
                referencia: row.referencia || null,
                tipoRegistro: row.tipo_registro || null,
                fechaRegistro: normalizeDateOnly(row.fecha_registro),
                fechaReferencia: normalizeDateOnly(row.fecha_referencia),
                valorEsperado: toNumber(row.valor_esperado),
                valorCobrado: toNumber(row.valor_cobrado),
                saldoPendiente: toNumber(row.saldo_pendiente),
                diasPendiente: Number(row.dias_pendiente || 0),
              }))
            : [],
        }
      : undefined,
    students: needsStudents
      ? {
          countRegulares: toNumber(
            studentsRevenueRows.find((r) => r.tipo_registro === "regular")?.cantidad
          ),
          totalIngresosRegulares: toNumber(
            studentsRevenueRows.find((r) => r.tipo_registro === "regular")?.total_ingresos
          ),
          countPractica: toNumber(
            studentsRevenueRows.find((r) => r.tipo_registro === "practica_adicional")?.cantidad
          ),
          totalIngresosPractica: toNumber(
            studentsRevenueRows.find((r) => r.tipo_registro === "practica_adicional")
              ?.total_ingresos
          ),
          countAptitud: toNumber(
            studentsRevenueRows.find((r) => r.tipo_registro === "aptitud_conductor")?.cantidad
          ),
          totalIngresosAptitud: toNumber(
            studentsRevenueRows.find((r) => r.tipo_registro === "aptitud_conductor")?.total_ingresos
          ),
          rows: studentsDetailRows.map((row) => ({
            id: row.id,
            nombre: row.nombre,
            dni: row.dni,
            tipo_registro: row.tipo_registro,
            categorias: row.categorias || [],
            fecha_inscripcion: normalizeDateOnly(row.fecha_inscripcion),
            valor_total: toNumber(row.valor_total),
            total_pagado: toNumber(row.pago_total),
            saldo_pendiente: Math.max(0, toNumber(row.valor_total) - toNumber(row.pago_total)),
          })),
        }
      : undefined,
  };
}

async function buildCsvResponse({
  pool,
  parts,
  from,
  to,
  ledgerTipo,
}: {
  pool: ReturnType<typeof getServerDbPool>;
  parts: QueryParts;
  from: string;
  to: string;
  ledgerTipo: "ingreso" | "gasto" | null;
}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode(`\uFEFF${buildCsvHeaderLine()}\n`));

        let after: LedgerCursor | null = null;

        while (true) {
          const ledgerRes = await fetchLedgerRowsChunk({
            pool,
            parts,
            ledgerTipo,
            limit: CSV_BATCH_SIZE,
            after,
          });

          if (ledgerRes.rows.length === 0) break;

          const chunk = ledgerRes.rows.map((row) => buildCsvLedgerLine(row)).join("\n");
          controller.enqueue(encoder.encode(`${chunk}\n`));

          if (ledgerRes.rows.length < CSV_BATCH_SIZE) break;
          const last = ledgerRes.rows[ledgerRes.rows.length - 1];
          after = {
            fecha: last._k_fecha_text,
            createdAt: last._k_created_at_text,
            tipo: last.tipo,
            id: String(last.id),
          };
        }

        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="informe-contable-${from}-a-${to}.csv"`,
    },
  });
}

export async function GET(request: Request) {
  const timing = createServerTiming();
  const authz = await timing.measure(
    "authz",
    () => authorizeApiRequest(ALLOWED_FINANCE_ROLES),
    "Autorizacion reportes"
  );
  if (!authz.ok) return authz.response;

  const perfil = authz.perfil as AllowedPerfil;
  const { error: scopeError } = getStaffReadSedeScope(perfil);
  if (scopeError) return NextResponse.json({ error: scopeError }, { status: 403 });

  if (perfil.rol === "super_admin") {
    return timing.apply(
      NextResponse.json(
        { error: "El super admin no tiene acceso a reportes financieros de escuelas." },
        { status: 403 }
      )
    );
  }
  const url = new URL(request.url);
  const dateRange = getCurrentMonthRange();
  const from = parseDateInput(url.searchParams.get("from"), dateRange.from);
  const to = parseDateInput(url.searchParams.get("to"), dateRange.to);
  const page = parseInteger(url.searchParams.get("page"), 0, 0, 10_000);
  const pageSize = parseInteger(url.searchParams.get("pageSize"), 20, 10, 10_000);
  const search = normalizeSearch(url.searchParams.get("q"));
  const requestedSchoolId = normalizeUuid(url.searchParams.get("escuela_id"));
  const requestedSedeId = normalizeUuid(url.searchParams.get("sede_id"));
  const format = url.searchParams.get("format");
  const rawLedgerTipo = url.searchParams.get("ledger_tipo");
  const ledgerTipo =
    rawLedgerTipo === "ingreso" || rawLedgerTipo === "gasto" ? rawLedgerTipo : null;
  const includes = parseReportIncludes(url.searchParams.get("include"));
  const filters: QueryFilters = {
    alumnoId: normalizeUuid(url.searchParams.get("alumno_id")),
    ingresoCategoria: url.searchParams.get("ingreso_categoria"),
    ingresoEstado: url.searchParams.get("ingreso_estado"),
    ingresoMetodo: url.searchParams.get("ingreso_metodo"),
    ingresoView: url.searchParams.get("ingreso_view"),
    gastoCategoria: url.searchParams.get("gasto_categoria"),
    gastoContraparte: url.searchParams.get("gasto_contraparte"),
    gastoEstado: url.searchParams.get("gasto_estado"),
    gastoMetodo: url.searchParams.get("gasto_metodo"),
    gastoView: url.searchParams.get("gasto_view"),
    recurrenteOnly: url.searchParams.get("recurrente") === "true",
  };

  try {
    const scope = resolveScope(request, perfil, requestedSchoolId, requestedSedeId);
    // Máximo 3 conexiones por informe para no bloquear a los demás usuarios de la instancia.
    const pool = withQueryConcurrency(getServerDbPool(), REPORT_QUERY_CONCURRENCY);
    const parts = await timing.measure(
      "query_build",
      () =>
        buildQueryParts({
          scope,
          from,
          to,
          search,
          filters,
        }),
      "Preparacion de SQL"
    );

    if (format === "csv") {
      const response = await timing.measure(
        "report_csv",
        () => buildCsvResponse({ pool, parts, from, to, ledgerTipo }),
        "Reporte contable CSV"
      );
      return timing.apply(response);
    }

    const response = await timing.measure(
      "report_json",
      () =>
        getServerReadCached({
          key: buildFinanceServerCacheKey("reports", perfil.rol, scope, url.searchParams),
          ttlMs: REPORT_CACHE_TTL_MS,
          tags: buildFinanceCacheTags("reports", scope),
          bypass: url.searchParams.get("fresh") === "1",
          loader: () =>
            buildJsonResponse({
              pool,
              parts,
              page,
              pageSize,
              perfil,
              scope,
              from,
              to,
              includes,
              ledgerTipo,
            }),
        }),
      "Reporte contable JSON"
    );
    return timing.apply(
      NextResponse.json(response, {
        headers: {
          "Cache-Control": `private, max-age=${Math.floor(REPORT_CACHE_TTL_MS / 1000)}, stale-while-revalidate=60`,
        },
      })
    );
  } catch (error) {
    console.error("[API REPORTES CONTABLES] Error:", error);
    return timing.apply(
      NextResponse.json({ error: "No se pudo generar el informe contable." }, { status: 500 })
    );
  }
}
