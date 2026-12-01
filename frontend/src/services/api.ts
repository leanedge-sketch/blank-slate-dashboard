import axios from "axios";
import { getAuthAccessToken } from "../lib/auth-session";
import { getApiBaseUrl } from "../lib/api-base";
import {
  DEFAULT_BUSINESS_UNITS,
  mergeBusinessUnitOptions,
} from "../utils/businessUnits";
const API_BASE_URL = getApiBaseUrl();

export const api = axios.create({
  baseURL: API_BASE_URL,
});

/** Routes that must not call getSession() during auth transitions (avoids AbortError races). */
function isPublicApiPath(url: string | undefined): boolean {
  if (!url) return false;
  return (
    url.includes("/auth/check-employee") ||
    url.includes("/auth/public-config")
  );
}

api.interceptors.request.use(async (config) => {
  if (isPublicApiPath(config.url)) {
    return config;
  }
  try {
    const token = await getAuthAccessToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Session read failed during auth churn — proceed without Authorization.
  }
  return config;
});

export interface Customer {
  customer_id: string;
  customer_name: string;
  display_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  product_alignment_scores?: Record<string, number> | null;
  latest_pricing_summary?: {
    by_product?: Record<
      string,
      {
        price_amount?: number;
        price_currency?: string;
        cost_amount?: number;
        cost_currency?: string;
        incoterm?: string;
        location_label?: string;
        valid_from?: string;
        updated_at?: string;
      }
    >;
  } | null;
  sales_stage?: string | null;
  website_url?: string | null;
  linkedin_company_url?: string | null;
  primary_contact_name?: string | null;
  primary_contact_email?: string | null;
  primary_contact_phone?: string | null;
  latest_profile_text?: string | null;
  latest_profile_updated_at?: string | null;
  latest_profile_research_meta?: ProfileResearchMeta | null;
  external_last_fetched_at?: string | null;
}

export interface ProfileResearchMeta {
  crm_interaction_count_full_text?: number;
  rag_document_count?: number;
  rag_chars?: number;
  rag_truncated?: boolean;
  crm_interaction_count?: number;
  crm_chars?: number;
  crm_truncated?: boolean;
  web_search_available?: boolean;
  web_search_chars?: number;
  web_truncated?: boolean;
  linkedin_available?: boolean;
  linkedin_chars?: number;
  linkedin_truncated?: boolean;
  total_research_chars_raw?: number;
  total_research_chars_sent?: number;
  context_max_chars?: number;
  context_capped?: boolean;
}

export interface Interaction {
  id: string;
  customer_id: string;
  user_id?: string | null;
  input_text?: string | null;
  ai_response?: string | null;
  file_url?: string | null;
  file_type?: string | null;
  tds_id?: string | null;
  pipeline_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  /** interactions = public.interactions; pipeline = sales_pipeline.ai_interactions */
  history_source?: "interactions" | "pipeline" | "chatgpt_export" | "conversation" | null;
}

export interface CustomerListResponse {
  customers: Customer[];
  total: number;
}

export interface InteractionListResponse {
  interactions: Interaction[];
  total: number;
  interactions_table_total?: number | null;
  conversation_total?: number | null;
  pipeline_total?: number | null;
  chatgpt_export_total?: number | null;
  conversation_logs?: Array<{
    id: string;
    content: string;
    created_at?: string | null;
    metadata?: Record<string, unknown>;
  }> | null;
}

export interface CustomerChatRequest {
  input_text: string;
  tds_id?: string | null;
  pipeline_id?: string | null;
}

export interface InteractionUpdate {
  input_text?: string | null;
  ai_response?: string | null;
  tds_id?: string | null;
  pipeline_id?: string | null;
}

export interface CustomerUpdate {
  customer_name?: string | null;
  display_id?: string | null;
  sales_stage?: string | null;
  website_url?: string | null;
  linkedin_company_url?: string | null;
  primary_contact_name?: string | null;
  primary_contact_email?: string | null;
  primary_contact_phone?: string | null;
}

export interface CustomerProfileFeedback {
  id: string;
  customer_id: string;
  rating: number;
  comment?: string | null;
  user_id?: string | null;
  created_at?: string | null;
}

export interface CustomerProfileFeedbackCreate {
  rating: number;
  comment?: string | null;
}

export interface CustomerProfileUpdate {
  profile_text: string;
}

// =============================
// CRM API Functions
// =============================

export async function fetchCustomers(params?: {
  limit?: number;
  offset?: number;
  q?: string;
  contact?: string;
  start_date?: string;
  end_date?: string;
  /** Full ICP text — only for detail views; list calls stay slim to avoid 504 timeouts. */
  include_profile?: boolean;
}): Promise<CustomerListResponse> {
  const res = await api.get<CustomerListResponse>("/crm/customers", {
    params: {
      limit: params?.limit ?? 1000,
      offset: params?.offset ?? 0,
      include_profile: params?.include_profile ?? false,
      ...(params?.q && { q: params.q }),
      ...(params?.contact && { contact: params.contact }),
      ...(params?.start_date && { start_date: params.start_date }),
      ...(params?.end_date && { end_date: params.end_date }),
    },
    timeout: 90_000,
  });
  return res.data;
}

export interface QuoteEnsurePipelineResponse {
  pipeline_id: string;
  customer_id?: string | null;
  created: boolean;
  reused: boolean;
  stage?: string | null;
}

export async function ensureQuotePipeline(body: {
  pipeline_id?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  chemical_type_id?: string | null;
  force_new?: boolean;
}): Promise<QuoteEnsurePipelineResponse> {
  const res = await api.post<QuoteEnsurePipelineResponse>(
    "/crm/quotes/ensure-pipeline",
    body,
  );
  return res.data;
}

export async function acceptQuoteOnPipeline(
  pipelineId: string,
  quotation?: Record<string, unknown>,
) {
  const res = await api.post<SalesPipeline>("/crm/quotes/accept", {
    pipeline_id: pipelineId,
    quotation,
  });
  return res.data;
}

export async function updateCustomerProfile(
  customerId: string,
  body: CustomerProfileUpdate
) {
  const res = await api.put<Customer>(`/crm/customers/${customerId}/profile`, body);
  return res.data;
}

/** Build AI ICP profile. Use quick=true to skip web/LinkedIn (faster, avoids Vercel 504). */
export async function buildCustomerProfile(
  customerId: string,
  options?: { quick?: boolean },
) {
  try {
    const res = await api.post<Customer>(
      `/crm/customers/${customerId}/build-profile`,
      {},
      {
        params: { quick: options?.quick ?? false },
        timeout: 180_000,
      },
    );
    return res.data;
  } catch (err: unknown) {
    const ax = err as {
      response?: { status?: number; data?: { detail?: string } };
      message?: string;
    };
    if (ax.response?.status === 504) {
      throw new Error(
        "Profile generation timed out (504). Try again with Quick build, or retry in a moment.",
      );
    }
    const detail = ax.response?.data?.detail;
    throw new Error(
      typeof detail === "string"
        ? detail
        : ax.message ?? "Failed to build profile.",
    );
  }
}

export async function fetchCustomerProfileFeedback(customerId: string, limit = 10) {
  const res = await api.get<CustomerProfileFeedback[]>(
    `/crm/customers/${customerId}/profile/feedback`,
    { params: { limit } }
  );
  return res.data;
}

export async function submitCustomerProfileFeedback(
  customerId: string,
  body: CustomerProfileFeedbackCreate
) {
  const res = await api.post<CustomerProfileFeedback>(
    `/crm/customers/${customerId}/profile/feedback`,
    body
  );
  return res.data;
}

// =============================
// PMS API Functions
// =============================

// Chemical Types
export async function fetchChemicalTypes(params?: { limit?: number; offset?: number }) {
  const res = await api.get<ChemicalTypeListResponse>("/pms/chemicals", {
    params: {
      limit: params?.limit ?? 200,
      offset: params?.offset ?? 0,
    },
  });
  return res.data;
}

export async function createChemicalType(data: ChemicalTypeCreate) {
  const res = await api.post<ChemicalType>("/pms/chemicals", data);
  const { notifyCatalogUpdated } = await import("../lib/catalogEvents");
  notifyCatalogUpdated();
  return res.data;
}

export async function updateChemicalType(id: string, data: ChemicalTypeUpdate) {
  const res = await api.put<ChemicalType>(`/pms/chemicals/${id}`, data);
  const { notifyCatalogUpdated } = await import("../lib/catalogEvents");
  notifyCatalogUpdated();
  return res.data;
}

export async function deleteChemicalType(id: string) {
  await api.delete(`/pms/chemicals/${id}`);
  const { notifyCatalogUpdated } = await import("../lib/catalogEvents");
  notifyCatalogUpdated();
}

export interface ChemicalTypeUpdate {
  name?: string | null;
  category?: string | null;
  hs_code?: string | null;
  applications?: string[] | null;
  spec_template?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
}

// TDS
export async function fetchTDS(params?: {
  limit?: number;
  offset?: number;
  brand?: string;
  grade?: string;
  owner?: string;
  chemical_type_id?: string;
}) {
  const res = await api.get<TdsListResponse>("/pms/tds", { params });
  return res.data;
}

export async function fetchTDSById(id: string) {
  const res = await api.get<Tds>(`/pms/tds/${id}`);
  return res.data;
}

export async function createTDS(data: TdsCreate) {
  const res = await api.post<Tds>("/pms/tds", data);
  return res.data;
}

export interface TdsCatalogBackfillResult {
  dry_run: boolean;
  catalog_products_scanned: number;
  existing_tds: number;
  created: number;
  skipped: number;
  errors: number;
  tds_total_after: number;
}

/** Create TDS rows from chemical_full_data catalog (one per product). */
export async function backfillTdsFromCatalog(dryRun = false) {
  const res = await api.post<TdsCatalogBackfillResult>(
    "/pms/tds/backfill-catalog",
    {},
    { params: { dry_run: dryRun } },
  );
  return res.data;
}

export interface TdsUpdate {
  chemical_type_id?: string | null;
  brand?: string | null;
  grade?: string | null;
  owner?: string | null;
  source?: string | null;
  specs?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
}

export async function updateTDS(id: string, data: TdsUpdate) {
  const res = await api.put<Tds>(`/pms/tds/${id}`, data);
  return res.data;
}

export async function deleteTDS(id: string) {
  await api.delete(`/pms/tds/${id}`);
}

// Partners
export async function fetchPartners(params?: {
  limit?: number;
  offset?: number;
  partner_name?: string;
}) {
  const res = await api.get<PartnerListResponse>("/pms/partners", { params });
  return res.data;
}

/** Ensure Chemical_Master_Data supplier names exist in partner_data (PMS providers). */
export async function syncCatalogSuppliersToPartners() {
  const res = await api.post<{
    supplier_names: number;
    partners_created: number;
    partners_total: number;
  }>("/pms/partners/sync-catalog-suppliers");
  return res.data;
}

export async function createPartner(data: PartnerCreate) {
  const res = await api.post<Partner>("/pms/partners", data);
  return res.data;
}

export interface PartnerUpdate {
  partner?: string | null;
  partner_country?: string | null;
  metadata?: Record<string, any> | null;
}

export async function updatePartner(id: string, data: PartnerUpdate) {
  const res = await api.put<Partner>(`/pms/partners/${id}`, data);
  return res.data;
}

export async function deletePartner(id: string) {
  await api.delete(`/pms/partners/${id}`);
}

// LeanChem Products
export async function fetchProducts(params?: {
  limit?: number;
  offset?: number;
  category?: string;
  product_type?: string;
  tds_id?: string;
}) {
  const res = await api.get<LeanchemProductListResponse>("/pms/products", { params });
  return res.data;
}

export async function createProduct(data: LeanchemProductCreate) {
  const res = await api.post<LeanchemProduct>("/pms/products", data);
  return res.data;
}

export interface LeanchemProductUpdate {
  tds_id?: string | null;
  category?: string | null;
  product_type?: string | null;
  sample_addis?: Record<string, any> | null;
  stock_addis?: Record<string, any> | null;
  stock_nairobi?: Record<string, any> | null;
  prices?: Record<string, any> | null;
}

export async function updateProduct(id: string, data: LeanchemProductUpdate) {
  const res = await api.put<LeanchemProduct>(`/pms/products/${id}`, data);
  return res.data;
}

export async function deleteProduct(id: string) {
  await api.delete(`/pms/products/${id}`);
}

// Pricing
export async function fetchPricing(params?: {
  limit?: number;
  offset?: number;
  partner_id?: string;
  tds_id?: string;
}) {
  const res = await api.get<CostingPricingListResponse>("/pms/pricing", { params });
  return res.data;
}

export async function createPricing(data: CostingPricingCreate) {
  const res = await api.post<CostingPricing>("/pms/pricing", data);
  return res.data;
}

export interface CostingPricingUpdate {
  partner_id?: string | null;
  tds_id?: string | null;
  rows?: Record<string, any>[] | null;
}

export async function updatePricing(
  partnerId: string,
  tdsId: string,
  data: CostingPricingUpdate
) {
  const res = await api.put<CostingPricing>(`/pms/pricing/${partnerId}/${tdsId}`, data);
  return res.data;
}

export async function deletePricing(partnerId: string, tdsId: string) {
  await api.delete(`/pms/pricing/${partnerId}/${tdsId}`);
}

// Partner Chemicals (simplified schema: vendor, country, metadata)
export interface PartnerChemical {
  id: string;
  vendor: string;
  country?: string | null;
  metadata?: Record<string, any> | null;
  created_at?: string | null;
  updated_at?: string | null;
  // Legacy fields for backward compatibility
  product_category?: string | null;
  sub_category?: string | null;
  product_name?: string | null;
  brand?: string | null;
  packing?: string | null;
  price?: number | null;
  competitive_price?: number | null;
  cost?: number | null;
  tds_id?: string | null;
}

export interface PartnerChemicalListResponse {
  partner_chemicals: PartnerChemical[];
  total: number;
}

export interface PartnerChemicalCreate {
  vendor: string;
  country?: string | null;
  metadata?: Record<string, any> | null;
  // Legacy flat fields (folded into metadata by backend)
  product_category?: string | null;
  sub_category?: string | null;
  product_name?: string | null;
  brand?: string | null;
  packing?: string | null;
  price?: number | null;
  competitive_price?: number | null;
  cost?: number | null;
  tds_id?: string | null;
}

export interface PartnerChemicalUpdate {
  vendor?: string | null;
  country?: string | null;
  metadata?: Record<string, any> | null;
  product_category?: string | null;
  sub_category?: string | null;
  product_name?: string | null;
  brand?: string | null;
  packing?: string | null;
  price?: number | null;
  competitive_price?: number | null;
  cost?: number | null;
  tds_id?: string | null;
}

export async function fetchPartnerChemicals(params?: {
  limit?: number;
  offset?: number;
  vendor?: string;
  product_category?: string;
  sub_category?: string;
}) {
  const res = await api.get<PartnerChemicalListResponse>("/pms/partner-chemicals", { params });
  return res.data;
}

export async function createPartnerChemical(data: PartnerChemicalCreate) {
  const res = await api.post<PartnerChemical>("/pms/partner-chemicals", data);
  return res.data;
}

export async function updatePartnerChemical(id: string, data: PartnerChemicalUpdate) {
  const res = await api.put<PartnerChemical>(`/pms/partner-chemicals/${id}`, data);
  return res.data;
}

export async function deletePartnerChemical(id: string) {
  await api.delete(`/pms/partner-chemicals/${id}`);
}

export async function fetchPartnerChemical(id: string) {
  const res = await api.get<PartnerChemical>(`/pms/partner-chemicals/${id}`);
  return res.data;
}

export async function fetchVendors() {
  const res = await api.get<string[]>("/pms/partner-chemicals/vendors");
  return res.data;
}

export async function fetchProductCategories() {
  const res = await api.get<string[]>("/pms/partner-chemicals/product-categories");
  return res.data;
}

export async function fetchSubCategories() {
  const res = await api.get<string[]>("/pms/partner-chemicals/sub-categories");
  return res.data;
}

// Chemical Full Data
export interface ChemicalFullData {
  id: number;
  uuid_id?: string | null;  // UUID for linking with pipelines
  vendor?: string | null;
  product_category?: string | null;
  sub_category?: string | null;
  product_name?: string | null;
  packing?: string | null;
  typical_application?: string | null;
  product_description?: string | null;
  hs_code?: string | null;
  price?: number | null;
  /** Synced from Pricing & Costing — read-only on master data grid. */
  current_price?: number | null;
  current_price_currency?: string | null;
  current_cost?: number | null;
  current_cost_currency?: string | null;
  industry?: string | null;
  sector?: string | null;
  generic_name?: string | null;
  product_type?: string | null;
  country_of_origin?: string | null;
  partner_id?: string | null;
  /** Linked TDS PDF URL — read-only, populated by API. */
  tds_document?: string | null;
}

export interface ChemicalFullDataListResponse {
  chemicals: ChemicalFullData[];
  total: number;
}

export interface ChemicalFullDataCreate {
  vendor?: string | null;
  product_category?: string | null;
  sub_category?: string | null;
  product_name?: string | null;
  packing?: string | null;
  typical_application?: string | null;
  product_description?: string | null;
  hs_code?: string | null;
  price?: number | null;
  industry?: string | null;
  sector?: string | null;
  generic_name?: string | null;
  product_type?: string | null;
  country_of_origin?: string | null;
  partner_id?: string | null;
}

export type ChemicalFullDataUpdate = Partial<ChemicalFullDataCreate>;

export async function fetchChemicalFullData(params?: {
  limit?: number;
  offset?: number;
  sector?: string;
  industry?: string;
  vendor?: string;
  product_category?: string;
  sub_category?: string;
  search?: string;
}) {
  const res = await api.get<ChemicalFullDataListResponse>("/pms/chemical-full-data", {
    params,
    timeout: 90_000,
  });
  return res.data;
}

export async function fetchChemicalFullDataById(id: number): Promise<ChemicalFullData> {
  const res = await api.get<ChemicalFullData>(`/pms/chemical-full-data/${id}`);
  return res.data;
}

/** Master catalog for Sales, CRM, PMS, Stock, and Reports (same table as PMS writes). */
export async function fetchSharedCatalog(params?: {
  limit?: number;
  offset?: number;
  sector?: string;
  industry?: string;
  vendor?: string;
  product_category?: string;
  sub_category?: string;
  search?: string;
  /** Cache-bust param (ignored by API) for fresh CRM/Sales catalog after PMS edits. */
  _t?: number;
}) {
  const res = await api.get<ChemicalFullDataListResponse>("/catalog/products", {
    params,
    timeout: 90_000,
  });
  return res.data;
}

export async function createChemicalFullData(data: ChemicalFullDataCreate) {
  const res = await api.post<ChemicalFullData>("/pms/chemical-full-data", data, {
    timeout: 90_000,
  });
  const { notifyCatalogUpdated, notifyCatalogProductUpserted } = await import(
    "../lib/catalogEvents"
  );
  notifyCatalogProductUpserted(res.data);
  notifyCatalogUpdated();
  return res.data;
}

export async function updateChemicalFullData(
  id: number,
  data: ChemicalFullDataUpdate
) {
  const res = await api.put<ChemicalFullData>(`/pms/chemical-full-data/${id}`, data);
  const { notifyCatalogUpdated, notifyCatalogProductUpserted } = await import(
    "../lib/catalogEvents"
  );
  notifyCatalogProductUpserted(res.data);
  notifyCatalogUpdated();
  return res.data;
}

export async function deleteChemicalFullData(id: number) {
  await api.delete(`/pms/chemical-full-data/${id}`);
  const { notifyCatalogUpdated } = await import("../lib/catalogEvents");
  notifyCatalogUpdated();
}

export async function fetchSectors() {
  const res = await api.get<string[]>("/pms/chemical-full-data/options/sectors");
  return res.data;
}

export async function fetchIndustries() {
  const res = await api.get<string[]>("/pms/chemical-full-data/options/industries");
  return res.data;
}

export async function fetchProductNames() {
  const res = await api.get<string[]>("/pms/chemical-full-data/options/product-names");
  return res.data;
}

export async function fetchProductCategoriesFullData() {
  const res = await api.get<string[]>("/pms/chemical-full-data/options/product-categories");
  return res.data;
}

export async function fetchSubCategoriesFullData() {
  const res = await api.get<string[]>("/pms/chemical-full-data/options/sub-categories");
  return res.data;
}

// =============================
// PMS: Chemical Types
// =============================
export interface ChemicalType {
  id: string;
  name: string;
  category?: string | null;
  hs_code?: string | null;
  applications?: string[] | null;
  spec_template?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
  created_at?: string | null;
}

export interface ChemicalTypeListResponse {
  chemicals: ChemicalType[];
  total: number;
}

export interface ChemicalTypeCreate {
  name: string;
  category?: string | null;
  hs_code?: string | null;
  applications?: string[] | null;
  spec_template?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
}

// =============================
// PMS: TDS Data
// =============================
export interface Tds {
  id: string;
  chemical_type_id?: string | null;
  brand?: string | null;
  grade?: string | null;
  owner?: string | null;
  source?: string | null;
  specs?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface TdsListResponse {
  tds: Tds[];
  total: number;
}

export interface TdsCreate {
  chemical_type_id?: string | null;
  brand?: string | null;
  grade?: string | null;
  owner?: string | null;
  source?: string | null;
  specs?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
}

export interface TdsDescriptionGenerateRequest {
  brand?: string | null;
  grade?: string | null;
  owner?: string | null;
  chemical_type_name?: string | null;
  use_web?: boolean;
}

export interface TdsDescriptionGenerateResponse {
  product_description?: string | null;
  ai_product_description?: string | null;
  description_source?: string | null;
}

export async function generateTdsDescription(
  data: TdsDescriptionGenerateRequest,
) {
  const res = await api.post<TdsDescriptionGenerateResponse>(
    "/pms/tds/generate-description",
    data,
  );
  return res.data;
}

// =============================
// PMS: Partners
// =============================
export interface Partner {
  id: string;
  partner?: string | null;
  partner_country?: string | null;
  metadata?: Record<string, any> | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface PartnerListResponse {
  partners: Partner[];
  total: number;
}

export interface PartnerCreate {
  partner?: string | null;
  partner_country?: string | null;
  metadata?: Record<string, any> | null;
}

// =============================
// PMS: LeanChem Products
// =============================
export interface LeanchemProduct {
  id: string;
  tds_id?: string | null;
  category?: string | null;
  product_type?: string | null;
  sample_addis?: Record<string, any> | null;
  stock_addis?: Record<string, any> | null;
  stock_nairobi?: Record<string, any> | null;
  prices?: Record<string, any> | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface LeanchemProductListResponse {
  products: LeanchemProduct[];
  total: number;
}

export interface LeanchemProductCreate {
  tds_id?: string | null;
  category?: string | null;
  product_type?: string | null;
  sample_addis?: Record<string, any> | null;
  stock_addis?: Record<string, any> | null;
  stock_nairobi?: Record<string, any> | null;
  prices?: Record<string, any> | null;
}

// =============================
// PMS: LeanChem Recommended Products (curated)
// =============================
export interface LeanChemRecommendedProduct {
  id: number;
  sector?: string | null;
  vendor?: string | null;
  product_category?: string | null;
  sub_category?: string | null;
  product_name: string;
  generic_name?: string | null;
  product_type?: string | null;
  packing?: string | null;
  hs_code?: string | null;
  country_of_origin?: string | null;
  industry?: string | null;
  source_master_row_no?: number | null;
  recommendation_notes?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface LeanChemRecommendedProductListResponse {
  products: LeanChemRecommendedProduct[];
  total: number;
}

export interface LeanChemRecommendedProductCreate {
  sector?: string | null;
  vendor?: string | null;
  product_category?: string | null;
  sub_category?: string | null;
  product_name: string;
  generic_name?: string | null;
  product_type?: string | null;
  packing?: string | null;
  hs_code?: string | null;
  country_of_origin?: string | null;
  industry?: string | null;
  source_master_row_no?: number | null;
  recommendation_notes?: string | null;
}

export interface LeanChemRecommendedProductUpdate {
  sector?: string | null;
  vendor?: string | null;
  product_category?: string | null;
  sub_category?: string | null;
  product_name?: string | null;
  generic_name?: string | null;
  product_type?: string | null;
  packing?: string | null;
  hs_code?: string | null;
  country_of_origin?: string | null;
  industry?: string | null;
  source_master_row_no?: number | null;
  recommendation_notes?: string | null;
}

export interface MasterDataProductSuggestion {
  master_row_no?: number | null;
  product_name?: string | null;
  generic_name?: string | null;
  product_type?: string | null;
  industry?: string | null;
  sector?: string | null;
  vendor?: string | null;
  product_category?: string | null;
  sub_category?: string | null;
  packing?: string | null;
  hs_code?: string | null;
  country_of_origin?: string | null;
  price?: number | null;
  cost?: number | null;
  match_label?: string | null;
}

export async function fetchLeanChemRecommendedProducts(params?: {
  limit?: number;
  offset?: number;
  sector?: string;
  vendor?: string;
  product_category?: string;
  search?: string;
}) {
  const res = await api.get<LeanChemRecommendedProductListResponse>(
    "/pms/lean-chem-products",
    { params },
  );
  return res.data;
}

export async function createLeanChemRecommendedProduct(
  data: LeanChemRecommendedProductCreate,
) {
  const res = await api.post<LeanChemRecommendedProduct>(
    "/pms/lean-chem-products",
    data,
  );
  return res.data;
}

export async function updateLeanChemRecommendedProduct(
  id: number,
  data: LeanChemRecommendedProductUpdate,
) {
  const res = await api.put<LeanChemRecommendedProduct>(
    `/pms/lean-chem-products/${id}`,
    data,
  );
  return res.data;
}

export async function deleteLeanChemRecommendedProduct(id: number) {
  await api.delete(`/pms/lean-chem-products/${id}`);
}

export async function fetchMasterDataProductSuggestions(search: string, limit = 10) {
  const res = await api.get<MasterDataProductSuggestion[]>(
    "/pms/lean-chem-products/suggestions",
    { params: { search, limit } },
  );
  return res.data;
}

// =============================
// PMS: Costing/Pricing
// =============================
export interface CostingPricingRow {
  incoterm?: string;
  cost_usd?: string | number;
  cost_etb?: string | number;
  price_usd?: string | number;
  price_etb?: string | number;
  [key: string]: unknown;
}

export interface CostingPricing {
  id?: string;
  partner_id: string;
  tds_id: string;
  rows?: CostingPricingRow[] | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface CostingPricingListResponse {
  pricing: CostingPricing[];
  total: number;
}

export interface CostingPricingCreate {
  partner_id: string;
  tds_id: string;
  rows?: Record<string, any>[] | null;
}

// Dashboard Models
export interface QuietCustomerSummary {
  customer_id: string;
  customer_name: string;
  display_id?: string | null;
}

export interface WeeklyInteractionCount {
  week_start: string;
  count: number;
}

export interface DashboardMetrics {
  total_customers: number;
  total_interactions: number;
  customers_with_interactions: number;
  sales_stages_distribution: Record<string, number>;
  quiet_customers: QuietCustomerSummary[];
  interactions_by_week: WeeklyInteractionCount[];
}

export async function downloadCrmReportPdf(params?: {
  start_date?: string;
  end_date?: string;
  days_back?: number;
  forecast_days?: number;
}): Promise<void> {
  const res = await api.get("/crm/reports/export/pdf", {
    params,
    responseType: "blob",
  });
  const blob = new Blob([res.data], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `crm-report-${new Date().toISOString().slice(0, 10)}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

// =============================
// SALES PIPELINE API
// =============================

// Pipeline Stages (union type) – must match backend PIPELINE_STAGES
export type PipelineStage =
  | "Lead ID"
  | "Discovery"
  | "Sample"
  | "Validation"
  | "Proposal"
  | "Confirmation"
  | "Closed"
  | "Lost";

export type Currency = "ETB" | "KES" | "USD" | "EUR";
export type Forex = "LeanChems" | "Client";
export type Incoterm = "Import of Record" | "Agency" | "Direct Import" | "Stock – Addis Ababa";
export {
  DEFAULT_BUSINESS_UNITS,
  mergeBusinessUnitOptions,
  type BusinessUnit,
  type DefaultBusinessUnit,
} from "../utils/businessUnits";

// Sales Pipeline Interfaces
export interface SalesPipeline {
  id: string;
  customer_id: string;
  tds_id?: string | null;
  chemical_type_id?: string | null;
  stage: PipelineStage;
  amount?: number | null;
  target_amount?: number | null;
  currency?: Currency | null;
  expected_close_date?: string | null; // ISO date string
  close_reason?: string | null;
  lead_source?: string | null;
  contact_per_lead?: string | null;
  business_model?: string | null;
  unit?: string | null;
  unit_price?: number | null;
  forex?: Forex | null;
  business_unit?: BusinessUnit | null;
  incoterm?: Incoterm | null;
  metadata?: Record<string, any> | null;
  ai_interactions?: Array<{
    timestamp: string;
    user_input: string;
    ai_response: string;
    user_id?: string | null;
  }> | null;
  created_at?: string | null;
  updated_at?: string | null;
  parent_pipeline_id?: string | null;
  version_number?: number | null;
  reason_for_stage_change?: string | null;
  reason_for_amount_change?: string | null;
  is_current_version?: boolean | null;
}

export interface SalesPipelineCreate {
  customer_id?: string;
  tds_id?: string | null;
  chemical_type_id?: string | null;
  stage: PipelineStage;
  amount?: number | null;
  currency?: Currency | null;
  expected_close_date?: string | null;
  close_reason?: string | null;
  lead_source?: string | null;
  contact_per_lead?: string | null;
  business_model?: string | null;
  unit?: string | null;
  unit_price?: number | null;
  forex?: Forex | null;
  business_unit?: BusinessUnit | null;
  incoterm?: Incoterm | null;
  metadata?: Record<string, any> | null;
  // Optional vendor name from partner_chemicals (we'll store it in metadata on the backend)
  vendor_name?: string | null;
  /** Required when creating a new pipeline deal */
  reason_for_stage_change?: string | null;
}

export interface SalesPipelineUpdate {
  customer_id?: string | null;
  tds_id?: string | null;
  chemical_type_id?: string | null;
  stage?: PipelineStage | null;
  amount?: number | null;
  target_amount?: number | null;
  currency?: Currency | null;
  expected_close_date?: string | null;
  close_reason?: string | null;
  lead_source?: string | null;
  contact_per_lead?: string | null;
  business_model?: string | null;
  unit?: string | null;
  unit_price?: number | null;
  forex?: Forex | null;
  business_unit?: BusinessUnit | null;
  incoterm?: Incoterm | null;
  metadata?: Record<string, any> | null;
  reason_for_stage_change?: string | null;
  reason_for_amount_change?: string | null;
}

export interface SalesPipelineListResponse {
  pipelines: SalesPipeline[];
  total: number;
}

export interface PipelineForecast {
  forecast_period_days: number;
  total_forecast_value: number;
  forecast_by_stage: Record<string, number>;
  forecast_by_week: Record<string, number>;
  pipeline_count: number;
}

export interface PipelineInsights {
  total_pipeline_value: number;
  forecast_value: number;
  stage_distribution: Record<string, number>;
  churn_risk_pipelines: Array<{
    pipeline_id: string;
    stage: string;
    days_in_stage: number;
    customer_id: string;
  }>;
  sample_effectiveness: number;
  sample_pass_count?: number;
  sample_fail_count?: number;
  sample_pending_count?: number;
  product_demand: Record<string, number>;
  insights_summary: string;
}

export interface StageDetectionResult {
  detected_stage: PipelineStage;
  confidence: "high" | "medium" | "low";
  reason: string;
  close_reason?: string | null;
  metadata?: Record<string, any>;
}

// Sales Pipeline API Functions
export async function fetchSalesPipelines(params?: {
  limit?: number;
  offset?: number;
  customer_id?: string;
  tds_id?: string;
  chemical_type_id?: string;
  stage?: PipelineStage;
  latest_per_deal?: boolean;
}) {
  const res = await api.get<SalesPipelineListResponse>("/sales-pipeline", {
    params: {
      limit: params?.limit ?? 100,
      offset: params?.offset ?? 0,
      customer_id: params?.customer_id,
      tds_id: params?.tds_id,
      chemical_type_id: params?.chemical_type_id,
      stage: params?.stage,
      latest_per_deal: params?.latest_per_deal ?? true,
    },
  });
  return res.data;
}

export async function fetchSalesPipelineById(id: string) {
  const res = await api.get<SalesPipeline>(`/sales-pipeline/${id}`);
  return res.data;
}

export async function fetchPipelineVersions(id: string) {
  const res = await api.get<SalesPipelineListResponse>(`/sales-pipeline/${id}/versions`);
  return res.data.pipelines;
}

export async function fetchPipelineInteractions(
  pipelineId: string,
  limit = 50
) {
  const res = await api.get<{ interactions: Interaction[]; total: number }>(
    `/sales-pipeline/${pipelineId}/interactions`,
    { params: { limit } }
  );
  return res.data;
}

export async function syncCustomerPipelines(
  customerId: string,
  useAi = false
) {
  const res = await api.post<{
    customer_id: string;
    interactions_processed: number;
    interactions_linked: number;
    pipelines_updated: number;
    crm_stage_sync?: {
      customer_id: string;
      sales_stage?: string;
      target_stage?: string;
      updated: number;
      created?: boolean;
    };
  }>(`/crm/customers/${customerId}/sync-pipelines`, {}, {
    params: { use_ai: useAi },
    timeout: 120_000,
  });
  return res.data;
}

export interface SyncAllPipelinesResult {
  customers_processed: number;
  total_interactions_linked: number;
  total_stage_updates: number;
  errors: number;
  total_customers: number;
  batches: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function postSyncPipelinesBatch(
  useAi: boolean,
  batchSize: number,
  offset: number,
): Promise<{
  customers_processed: number;
  total_interactions_linked: number;
  total_stage_updates: number;
  errors?: number;
  offset: number;
  limit: number;
  next_offset: number;
  total_customers: number;
  has_more: boolean;
}> {
  const res = await api.post<{
    customers_processed: number;
    total_interactions_linked: number;
    total_stage_updates: number;
    errors?: number;
    offset: number;
    limit: number;
    next_offset: number;
    total_customers: number;
    has_more: boolean;
  }>("/crm/sync-pipelines-all", {}, {
    params: {
      use_ai: useAi,
      fast: !useAi,
      limit: batchSize,
      offset,
      include_results: false,
    },
    timeout: 55_000,
  });
  return res.data;
}

export async function syncAllCustomerPipelines(
  useAi = false,
  options?: {
    batchSize?: number;
    onProgress?: (info: {
      batch: number;
      processed: number;
      total: number;
      errors: number;
    }) => void;
  },
): Promise<SyncAllPipelinesResult> {
  let batchSize = options?.batchSize ?? 8;
  let offset = 0;
  let batch = 0;
  let hasMore = true;
  const aggregated: SyncAllPipelinesResult = {
    customers_processed: 0,
    total_interactions_linked: 0,
    total_stage_updates: 0,
    errors: 0,
    total_customers: 0,
    batches: 0,
  };

  while (hasMore) {
    batch += 1;
    let data: Awaited<ReturnType<typeof postSyncPipelinesBatch>> | null = null;
    const maxAttempts = 4;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        data = await postSyncPipelinesBatch(useAi, batchSize, offset);
        break;
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response?.status;
        const retryable = status === 504 || status === 502 || status === 503;
        if (retryable && attempt < maxAttempts) {
          if (batchSize > 3) {
            batchSize = Math.max(3, Math.floor(batchSize / 2));
          }
          await sleep(1500 * attempt);
          continue;
        }
        throw err;
      }
    }

    if (!data) {
      break;
    }

    aggregated.customers_processed += data.customers_processed;
    aggregated.total_interactions_linked += data.total_interactions_linked;
    aggregated.total_stage_updates += data.total_stage_updates;
    aggregated.errors += data.errors ?? 0;
    aggregated.total_customers = data.total_customers;
    aggregated.batches = batch;

    options?.onProgress?.({
      batch,
      processed: data.next_offset ?? offset + batchSize,
      total: data.total_customers,
      errors: aggregated.errors,
    });

    hasMore = Boolean(data.has_more);
    offset = data.next_offset ?? offset + batchSize;

    if (!data.customers_processed && !hasMore) {
      break;
    }

    // Brief pause between batches to reduce gateway pressure
    if (hasMore) {
      await sleep(400);
    }
  }

  return aggregated;
}

export async function createSalesPipeline(data: SalesPipelineCreate) {
  const res = await api.post<SalesPipeline>("/sales-pipeline", data);
  return res.data;
}

export async function updateSalesPipeline(
  id: string,
  data: SalesPipelineUpdate
) {
  const res = await api.put<SalesPipeline>(`/sales-pipeline/${id}`, data);
  return res.data;
}

export async function deleteSalesPipeline(id: string) {
  await api.delete(`/sales-pipeline/${id}`);
}

export interface SalesQuotation {
  id: string;
  pipeline_id: string;
  version: number;
  target_amount: number;
  currency: string;
  file_url?: string | null;
  is_accepted: boolean;
  created_at?: string | null;
  created_by?: string | null;
}

export async function fetchSalesQuotations(pipelineId: string): Promise<SalesQuotation[]> {
  const res = await api.get<{ quotations: SalesQuotation[]; total: number }>(
    `/sales-pipeline/${pipelineId}/quotations`,
  );
  return res.data.quotations ?? [];
}

export async function createSalesQuotation(
  pipelineId: string,
  data: { target_amount: number; currency?: string; file_url?: string | null },
): Promise<SalesQuotation> {
  const res = await api.post<SalesQuotation>(
    `/sales-pipeline/${pipelineId}/quotations`,
    data,
  );
  return res.data;
}

export async function acceptSalesQuotation(
  pipelineId: string,
  quotationId: string,
): Promise<SalesQuotation> {
  const res = await api.post<SalesQuotation>(
    `/sales-pipeline/${pipelineId}/quotations/${quotationId}/accept`,
  );
  return res.data;
}

export type ExtractedQuoteFields = {
  product_name: string | null;
  quantity: number | null;
  unit: string | null;
  target_amount: number | null;
  currency: string | null;
  incoterm: string | null;
};

export async function extractQuotePdf(file: File): Promise<{
  fields: ExtractedQuoteFields;
  provider_used?: string;
  is_fallback?: boolean;
}> {
  const form = new FormData();
  form.append("file", file);
  const res = await api.post("/sales/extract-pdf", form);
  return res.data;
}

export async function advancePipelineStage(
  id: string,
  newStage: PipelineStage,
  metadataUpdates?: Record<string, any>
) {
  const res = await api.post<SalesPipeline>(
    `/sales-pipeline/${id}/advance-stage`,
    {
      new_stage: newStage,
      metadata_updates: metadataUpdates,
    }
  );
  return res.data;
}

export async function autoDetectStage(data: {
  interaction_text: string;
  current_stage?: PipelineStage | null;
  customer_name?: string | null;
  product_name?: string | null;
}) {
  const res = await api.post<StageDetectionResult>(
    "/sales-pipeline/auto-detect",
    data
  );
  return res.data;
}

export async function autoAdvancePipelineStage(
  id: string,
  data: {
    interaction_text: string;
    customer_name?: string | null;
    product_name?: string | null;
  }
) {
  const res = await api.post<SalesPipeline>(
    `/sales-pipeline/${id}/auto-advance`,
    data
  );
  return res.data;
}

// Get business models from Business_Model table
export async function fetchBusinessModels(): Promise<string[]> {
  try {
    const res = await api.get<{ business_models: string[] }>(
      "/sales-pipeline/business-models"
    );
    return res.data.business_models || [];
  } catch (error) {
    console.warn("Failed to fetch business models from API:", error);
    return [];
  }
}

export async function fetchBusinessUnits(): Promise<string[]> {
  try {
    const res = await api.get<{ business_units: string[] }>(
      "/sales-pipeline/business-units",
    );
    return mergeBusinessUnitOptions(res.data.business_units || []);
  } catch (error) {
    console.warn("Failed to fetch business units from API:", error);
    return [...DEFAULT_BUSINESS_UNITS];
  }
}

export async function createBusinessUnit(name: string): Promise<{
  name: string;
  business_units: string[];
}> {
  const res = await api.post<{ name: string; business_units?: string[] }>(
    "/sales-pipeline/business-units",
    { name },
  );
  return {
    name: res.data.name,
    business_units: mergeBusinessUnitOptions(res.data.business_units || [res.data.name]),
  };
}

// Get supported currencies
export async function fetchCurrencies(): Promise<Currency[]> {
  try {
    const res = await api.get<{ currencies: Currency[] }>(
      "/sales-pipeline/currencies"
    );
    return res.data.currencies;
  } catch (error) {
    // Fallback to hardcoded currencies if API fails
    console.warn("Failed to fetch currencies from API, using default:", error);
    return ["ETB", "KES", "USD", "EUR"];
  }
}

// Get pipeline stages
export async function fetchPipelineStages(): Promise<PipelineStage[]> {
  const res = await api.get<{ stages: PipelineStage[] }>(
    "/sales-pipeline/stages"
  );
  return res.data.stages;
}

export async function getPipelineForecast(params?: {
  days_ahead?: number;
  customer_id?: string;
}) {
  const res = await api.get<PipelineForecast>("/sales-pipeline/forecast", {
    params: {
      days_ahead: params?.days_ahead ?? 30,
      customer_id: params?.customer_id,
    },
  });
  return res.data;
}

export async function getPipelineInsights(params?: {
  customer_id?: string;
  tds_id?: string;
  days_back?: number;
  /** Skip AI narrative — faster, avoids Vercel 504 (default true). */
  quick?: boolean;
}) {
  const res = await api.get<PipelineInsights>("/sales-pipeline/insights", {
    params: {
      customer_id: params?.customer_id,
      tds_id: params?.tds_id,
      days_back: params?.days_back ?? 90,
      quick: params?.quick ?? true,
    },
    timeout: 90_000,
  });
  return res.data;
}

export interface StockReportSummary {
  stock_product_count: number;
  total_available_kg: number;
  addis_available_kg: number;
  sez_available_kg: number;
  nairobi_available_kg: number;
  low_stock_sku_count: number;
  catalog_linked_sku_count: number;
  pipeline_linked_movements: number;
  customer_linked_movements: number;
}

export interface PmsReportSummary {
  catalog_product_count: number;
  catalog_with_current_price: number;
  active_pricing_records: number;
  total_pricing_records: number;
  pricing_location_count: number;
  catalog_with_stock_link: number;
}

export interface PipelineFulfillmentRisk {
  pipeline_id: string;
  customer_id: string;
  customer_name?: string | null;
  catalog_uuid_id?: string | null;
  product_name?: string | null;
  stage: string;
  deal_quantity?: number | null;
  deal_unit?: string | null;
  addis_available_kg: number;
  total_available_kg: number;
  exceeds_addis_stock: boolean;
}

export interface IntegratedLinkStats {
  open_pipeline_deals: number;
  open_deals_with_catalog_product: number;
  open_deals_checked_for_stock: number;
  deals_exceeding_addis_stock: number;
}

export interface TradeTransitReportSummary {
  shipment_count: number;
  linked_to_catalog_count: number;
  linked_to_crm_count: number;
  unique_clients_count: number;
  total_quantity_kg: number;
  avg_landed_cost_etb_per_kg?: number | null;
  avg_gross_margin_pct?: number | null;
  recent_shipments: Array<{
    id: string;
    client_name?: string | null;
    customer_id?: string | null;
    chemical_type_id?: string | null;
    quantity_kg?: number | null;
    landed_etb_per_kg?: number | null;
    gross_margin_pct?: number | null;
    status?: string | null;
    created_at?: string | null;
  }>;
}

export interface IntegratedReportSnapshot {
  stock: StockReportSummary;
  pms: PmsReportSummary;
  trade_transit: TradeTransitReportSummary;
  links: IntegratedLinkStats;
  fulfillment_risks: PipelineFulfillmentRisk[];
  product_demand_top: Array<{ product_key: string; quote_count: number }>;
}

export interface ExecutiveSalesSummaryRow {
  stage: string;
  currency?: string | null;
  total_deals: number;
  pipeline_value_usd: number;
}

export interface ExecutiveTransitSummaryRow {
  status: string;
  active_shipments: number;
  total_transit_value: number;
}

export interface ExecutiveStockAlertRow {
  product_id?: string | null;
  product_name: string;
  location: string;
  available_kg: number;
  minimum_stock_threshold: number;
  deficit_kg: number;
}

export interface ExecutiveCrmActivityRow {
  window_key: string;
  new_customers_7d: number;
  interactions_7d: number;
  total_customers: number;
  refreshed_at?: string | null;
}

export interface ExecutiveReportSnapshot {
  financials?: {
    sales_summary?: ExecutiveSalesSummaryRow[];
    transit_summary?: ExecutiveTransitSummaryRow[];
  };
  sales_summary: ExecutiveSalesSummaryRow[];
  transit_summary: ExecutiveTransitSummaryRow[];
  stock_alerts?: ExecutiveStockAlertRow[];
  crm_activity?: ExecutiveCrmActivityRow | null;
}

export async function fetchIntegratedReport(params?: { days_back?: number }) {
  const request = () =>
    api.get<IntegratedReportSnapshot>("/reports/integrated", {
      params: { days_back: params?.days_back ?? 90 },
      timeout: 120_000,
    });

  try {
    const res = await request();
    return res.data;
  } catch (err: unknown) {
    const ax = err as { response?: { status?: number } };
    if (ax.response?.status === 504) {
      await new Promise((r) => setTimeout(r, 2000));
      const res = await request();
      return res.data;
    }
    throw err;
  }
}

/** Canonical MV-backed executive summary (fast path). */
export async function fetchExecutiveSummary() {
  const res = await api.get<ExecutiveReportSnapshot>("/reports/executive-summary", {
    timeout: 30_000,
  });
  return res.data;
}

/** Alias for older callers. */
export async function fetchExecutiveReportSnapshot() {
  return fetchExecutiveSummary();
}

export interface ExecutiveBriefingStatus {
  briefing_enabled: boolean;
  timezone: string;
  email_configured: boolean;
  recipients_configured: boolean;
  recipient_count: number;
  already_sent_this_week: boolean;
  is_briefing_weekday: boolean;
  last: {
    created_at?: string | null;
    email_status?: string | null;
    email_error?: string | null;
    provider_used?: string | null;
    is_fallback?: boolean;
    recipient_count?: number;
  } | null;
}

export async function fetchExecutiveBriefingStatus() {
  const res = await api.get<ExecutiveBriefingStatus>("/reports/executive/briefing/status", {
    timeout: 15_000,
  });
  return res.data;
}

export interface ExecutiveBriefingRunResult {
  ok: boolean;
  emailed?: boolean;
  email_status?: string;
  email_error?: string | null;
  recipient_count?: number;
  recipients?: string[];
  provider_used?: string;
  is_fallback?: boolean;
}

export async function runExecutiveBriefing(send = true) {
  const res = await api.post<ExecutiveBriefingRunResult>(
    "/reports/executive/briefing/run",
    null,
    {
      params: { send },
      timeout: 180_000,
    },
  );
  return res.data;
}

// =============================
// STOCK MANAGEMENT
// =============================

export interface Product {
  id: string;
  chemical: string;
  chemical_type: string;
  brand: string;
  packaging: string;
  kg_per_unit: number;
  use_case: "sales" | "internal";
  tds_id?: string | null;
  catalog_uuid_id?: string | null;
  tds_link?: string | null;
  minimum_stock_threshold?: number | null;
  seo_description?: string | null;
  technical_summary?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  total_stock_addis_ababa: number;
  total_stock_sez_kenya: number;
  total_stock_nairobi_partner: number;
  reserved_stock_addis_ababa: number;
  reserved_stock_sez_kenya: number;
  reserved_stock_nairobi_partner: number;
  available_stock_addis_ababa: number;
  available_stock_sez_kenya: number;
  available_stock_nairobi_partner: number;
  total_stock: number;
  total_reserved_stock: number;
  total_available_stock: number;
}

export interface ProductCreate {
  chemical: string;
  chemical_type: string;
  brand: string;
  packaging: string;
  kg_per_unit: number;
  use_case: "sales" | "internal";
  tds_id?: string | null;
  catalog_uuid_id?: string | null;
  tds_link?: string | null;
}

export interface ProductUpdate {
  chemical?: string;
  chemical_type?: string;
  brand?: string;
  packaging?: string;
  kg_per_unit?: number;
  use_case?: "sales" | "internal";
  tds_id?: string | null;
  catalog_uuid_id?: string | null;
  tds_link?: string | null;
  minimum_stock_threshold?: number | null;
}

export interface StockMovement {
  id: string;
  product_id: string;
  tds_id?: string | null;
  date: string; // ISO date string
  location: "addis_ababa" | "sez_kenya" | "nairobi_partner";
  transaction_type: "Sales" | "Purchase" | "Inter-company transfer" | "Sample" | "Damage" | "Stock Availability";
  unit: string;
  beginning_balance: number;
  purchase_kg: number;
  sold_kg: number;
  purchase_direct_shipment_kg: number;
  sold_direct_shipment_kg: number;
  sample_or_damage_kg: number;
  inter_company_transfer_kg: number;
  transfer_to_location?: "addis_ababa" | "sez_kenya" | "nairobi_partner" | null;
  balance_kg: number;
  supplier_id?: string | null;
  supplier_name?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  pipeline_id?: string | null;
  catalog_uuid_id?: string | null;
  business_model?: "Stock" | "Direct Delivery" | null;
  brand?: string | null;
  reference?: string | null;
  remark?: string | null;
  warehouse?: string | null;
  batch_id?: string | null;
  expiry_date?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface StockMovementCreate {
  product_id: string;
  tds_id?: string | null;
  date: string; // ISO date string
  location: "addis_ababa" | "sez_kenya" | "nairobi_partner";
  transaction_type: "Sales" | "Purchase" | "Inter-company transfer" | "Sample" | "Damage" | "Stock Availability";
  unit?: string;
  beginning_balance?: number;
  purchase_kg?: number;
  sold_kg?: number;
  purchase_direct_shipment_kg?: number;
  sold_direct_shipment_kg?: number;
  sample_or_damage_kg?: number;
  inter_company_transfer_kg?: number;
  transfer_to_location?: "addis_ababa" | "sez_kenya" | "nairobi_partner" | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  pipeline_id?: string | null;
  catalog_uuid_id?: string | null;
  business_model?: "Stock" | "Direct Delivery" | null;
  brand?: string | null;
  reference?: string | null;
  remark?: string | null;
  warehouse?: string | null;
  batch_id?: string | null;
  expiry_date?: string | null;
}

export interface StockMovementUpdate {
  date?: string;
  location?: "addis_ababa" | "sez_kenya" | "nairobi_partner";
  transaction_type?: "Sales" | "Purchase" | "Inter-company transfer" | "Sample" | "Damage" | "Stock Availability";
  unit?: string;
  beginning_balance?: number;
  purchase_kg?: number;
  sold_kg?: number;
  purchase_direct_shipment_kg?: number;
  sold_direct_shipment_kg?: number;
  sample_or_damage_kg?: number;
  inter_company_transfer_kg?: number;
  transfer_to_location?: "addis_ababa" | "sez_kenya" | "nairobi_partner" | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  pipeline_id?: string | null;
  catalog_uuid_id?: string | null;
  business_model?: "Stock" | "Direct Delivery" | null;
  brand?: string | null;
  reference?: string | null;
  remark?: string | null;
  warehouse?: string | null;
  batch_id?: string | null;
  expiry_date?: string | null;
}

export interface ProductListResponse {
  products: Product[];
  total: number;
  limit: number;
  offset: number;
}

export interface StockMovementListResponse {
  movements: StockMovement[];
  total: number;
  limit: number;
  offset: number;
}

export interface StockAvailabilitySummary {
  product_id: string;
  product_name: string;
  chemical: string;
  brand: string;
  addis_ababa_stock: number;
  sez_kenya_stock: number;
  nairobi_partner_stock: number;
  total_stock: number;
  addis_ababa_reserved: number;
  sez_kenya_reserved: number;
  nairobi_partner_reserved: number;
  total_reserved: number;
  addis_ababa_available: number;
  sez_kenya_available: number;
  nairobi_partner_available: number;
  total_available: number;
  minimum_stock_threshold?: number;
  is_low_stock?: boolean;
}

export interface StockCatalogAvailability {
  catalog_uuid_id?: string | null;
  product_name: string;
  chemical: string;
  stock_product_count: number;
  stock_product_id?: string | null;
  addis_ababa_stock: number;
  sez_kenya_stock: number;
  nairobi_partner_stock: number;
  total_stock: number;
  addis_ababa_available: number;
  sez_kenya_available: number;
  nairobi_partner_available: number;
  total_available: number;
}

export interface StockPipelineContext {
  pipeline_id: string;
  customer_id: string;
  customer_name?: string | null;
  catalog_uuid_id?: string | null;
  tds_id?: string | null;
  product_name?: string | null;
  deal_quantity?: number | null;
  deal_unit?: string | null;
  availability?: StockCatalogAvailability | null;
  recent_movements: StockMovement[];
  quantity_exceeds_addis_stock: boolean;
}

// Stock Product API functions
export async function fetchStockProducts(params?: {
  limit?: number;
  offset?: number;
  chemical?: string;
  brand?: string;
  use_case?: "sales" | "internal";
}): Promise<ProductListResponse> {
  const response = await api.get<ProductListResponse>("/stock/products", { params });
  return response.data;
}

export async function fetchStockProductById(productId: string): Promise<Product> {
  const response = await api.get<Product>(`/stock/products/${productId}`);
  return response.data;
}

export async function fetchStockProductByTdsId(tdsId: string): Promise<Product> {
  const response = await api.get<Product>(`/stock/products/by-tds/${tdsId}`);
  return response.data;
}

export async function createStockProduct(product: ProductCreate): Promise<Product> {
  const response = await api.post<Product>("/stock/products", product);
  return response.data;
}

export async function updateStockProduct(productId: string, product: ProductUpdate): Promise<Product> {
  const response = await api.put<Product>(`/stock/products/${productId}`, product);
  return response.data;
}

export async function deleteStockProduct(productId: string): Promise<void> {
  await api.delete(`/stock/products/${productId}`);
}

// Stock Movement API functions
export async function fetchStockMovements(params?: {
  limit?: number;
  offset?: number;
  product_id?: string;
  location?: "addis_ababa" | "sez_kenya" | "nairobi_partner";
  transaction_type?: "Sales" | "Purchase" | "Inter-company transfer" | "Sample" | "Damage";
  business_model?: string;
  start_date?: string;
  end_date?: string;
  customer_id?: string;
  pipeline_id?: string;
  catalog_uuid_id?: string;
}): Promise<StockMovementListResponse> {
  const response = await api.get<StockMovementListResponse>("/stock/movements", { params });
  return response.data;
}

export async function fetchStockMovementById(movementId: string): Promise<StockMovement> {
  const response = await api.get<StockMovement>(`/stock/movements/${movementId}`);
  return response.data;
}

export async function createStockMovement(movement: StockMovementCreate): Promise<StockMovement> {
  const response = await api.post<StockMovement>("/stock/movements", movement);
  return response.data;
}

export async function createAtomicStockTransfer(body: {
  product_id: string;
  source_location: "addis_ababa" | "sez_kenya" | "nairobi_partner";
  dest_location: "addis_ababa" | "sez_kenya" | "nairobi_partner";
  quantity: number;
  batch_id?: string | null;
  expiry_date?: string | null;
  notes?: string;
}): Promise<StockMovement> {
  const response = await api.post<StockMovement>("/stock/transfers", body);
  return response.data;
}

export async function updateStockMovement(
  movementId: string,
  movement: StockMovementUpdate
): Promise<StockMovement> {
  const response = await api.put<StockMovement>(`/stock/movements/${movementId}`, movement);
  return response.data;
}

export async function deleteStockMovement(movementId: string): Promise<void> {
  await api.delete(`/stock/movements/${movementId}`);
}

// Stock Availability API functions
export async function fetchStockAvailability(params?: {
  limit?: number;
  offset?: number;
  chemical?: string;
  brand?: string;
}): Promise<StockAvailabilitySummary[]> {
  const response = await api.get<StockAvailabilitySummary[]>("/stock/availability", { params });
  return response.data;
}

export async function fetchStockAvailabilityByCatalog(
  catalogUuidId: string,
  params?: { tds_id?: string },
): Promise<StockCatalogAvailability> {
  const response = await api.get<StockCatalogAvailability>(
    `/stock/availability/by-catalog/${catalogUuidId}`,
    { params },
  );
  return response.data;
}

export async function fetchPipelineStockContext(
  pipelineId: string,
): Promise<StockPipelineContext> {
  const response = await api.get<StockPipelineContext>(
    `/stock/context/pipeline/${pipelineId}`,
  );
  return response.data;
}

// =============================
// AUTHENTICATION / EMPLOYEE CHECK
// =============================

export interface EmployeeCheckResponse {
  is_employee: boolean;
  email: string;
  role: string | null;
  name: string | null;
}

export async function checkEmployeeStatus(email: string): Promise<EmployeeCheckResponse> {
  const response = await api.get<EmployeeCheckResponse>("/auth/check-employee", {
    params: { email },
  });
  return response.data;
}

/** Verify employee using the signed-in user's JWT (server uses admin/service client). */
export async function verifyEmployeeWithSession(): Promise<EmployeeCheckResponse> {
  const response = await api.get<EmployeeCheckResponse>("/auth/verify-employee");
  return response.data;
}

export const ADMIN_PASSWORD_RESET_EMAIL = "katysolomon95@gmail.com";

export interface PasswordChangeMessageResponse {
  message: string;
  expires_in_minutes?: number;
}

export interface PasswordResetRequestResponse {
  message: string;
  admin_email: string;
  target_email: string;
  email_sent: boolean;
  telegram_sent?: boolean;
  stored?: boolean;
  expires_in_hours?: number;
}

export interface PendingPasswordReset {
  id: string;
  email: string;
  name?: string | null;
  reason?: string | null;
  requested_at?: string | null;
  expires_at?: string | null;
}

let pendingResetCache: { at: number; rows: PendingPasswordReset[] } | null = null;

export function clearPendingPasswordResetCache() {
  pendingResetCache = null;
}

/** Password reset requests waiting for an administrator on the Employees page. */
export async function fetchPendingPasswordResets(options?: {
  fresh?: boolean;
}): Promise<PendingPasswordReset[]> {
  if (
    !options?.fresh &&
    pendingResetCache &&
    Date.now() - pendingResetCache.at < 15000
  ) {
    return pendingResetCache.rows;
  }
  const response = await api.get<{ requests: PendingPasswordReset[] }>(
    "/auth/password-reset/pending",
  );
  const rows = response.data.requests || [];
  pendingResetCache = { at: Date.now(), rows };
  return rows;
}

export async function completePasswordReset(body: {
  email: string;
  new_password: string;
}): Promise<{ message: string; email: string }> {
  clearPendingPasswordResetCache();
  const response = await api.post<{ message: string; email: string }>(
    "/auth/password-reset/complete",
    body,
  );
  return response.data;
}

export async function dismissPasswordReset(email: string): Promise<void> {
  clearPendingPasswordResetCache();
  await api.post("/auth/password-reset/dismiss", { email });
}

export interface PasswordResetVerifyResponse {
  valid: boolean;
  email: string;
  name?: string | null;
  role?: string | null;
  reason?: string;
}

/** Send a signed password reset link to katysolomon95@gmail.com so a new password can be assigned. */
export async function requestPasswordResetLink(body: {
  email: string;
  reason?: "forgot_password" | "change_password";
  redirect_base?: string;
}): Promise<PasswordResetRequestResponse> {
  const response = await api.post<PasswordResetRequestResponse>(
    "/auth/password-reset/request",
    body,
  );
  return response.data;
}

/** Verify a signed password reset token and retrieve the target employee's email and name. */
export async function verifyPasswordResetToken(
  token: string,
): Promise<PasswordResetVerifyResponse> {
  const response = await api.get<PasswordResetVerifyResponse>(
    "/auth/password-reset/verify",
    { params: { token } },
  );
  return response.data;
}

export interface EmployeeRecord {
  email: string;
  name?: string | null;
  role?: string | null;
}

export async function fetchEmployees(): Promise<EmployeeRecord[]> {
  const response = await api.get<{ employees: EmployeeRecord[] }>("/auth/employees");
  return response.data.employees;
}

export async function saveEmployee(body: {
  email: string;
  name?: string;
  role: string;
  password?: string;
}): Promise<{ employee: EmployeeRecord; password_assigned: boolean }> {
  const response = await api.post<{
    employee: EmployeeRecord;
    password_assigned: boolean;
  }>("/auth/employees", body);
  return response.data;
}

export async function setEmployeePassword(body: {
  email: string;
  new_password: string;
}): Promise<{ message: string; email: string }> {
  clearPendingPasswordResetCache();
  const response = await api.post<{ message: string; email: string }>(
    "/auth/employees/password",
    body,
  );
  return response.data;
}

/** Assign a new password to the target user using the signed reset token. */
export async function assignPasswordWithToken(body: {
  token: string;
  new_password: string;
}): Promise<{ message: string; email: string }> {
  const response = await api.post<{ message: string; email: string }>(
    "/auth/password-reset/assign",
    body,
  );
  return response.data;
}

/** One-step change (no email code). Prefer startPasswordChange + confirmPasswordChange. */
export async function changePassword(body: {
  current_password: string;
  new_password: string;
}): Promise<PasswordChangeMessageResponse & { email_sent?: boolean; notice?: string }> {
  const response = await api.post<
    PasswordChangeMessageResponse & { email_sent?: boolean; notice?: string }
  >("/auth/change-password", body);
  return response.data;
}

/** Verify current password and email a 6-digit code to the signed-in user. */
export async function startPasswordChange(body: {
  current_password: string;
  new_password: string;
}): Promise<
  PasswordChangeMessageResponse & { email_sent?: boolean; expires_in_minutes?: number }
> {
  const response = await api.post<
    PasswordChangeMessageResponse & {
      email_sent?: boolean;
      expires_in_minutes?: number;
    }
  >("/auth/change-password/start", body);
  return response.data;
}

export async function confirmPasswordChange(body: {
  verification_code: string;
  new_password: string;
}): Promise<PasswordChangeMessageResponse> {
  const response = await api.post<PasswordChangeMessageResponse>(
    "/auth/change-password/confirm",
    body,
  );
  return response.data;
}

