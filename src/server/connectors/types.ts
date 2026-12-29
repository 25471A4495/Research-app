export type ServiceHealthStatus = 'Healthy' | 'Degraded' | 'Unavailable' | 'Not Configured';

export type ResearchSourceId =
  | 'crossref'
  | 'openalex'
  | 'semantic_scholar'
  | 'pubmed'
  | 'europe_pmc'
  | 'arxiv'
  | 'doaj';

export interface ResearchPaperRecord {
  id: string;
  source: ResearchSourceId;
  sourceLabel: string;
  title: string;
  authors: string[];
  year: number | null;
  journal: string | null;
  abstract: string | null;
  doi: string | null;
  pmid: string | null;
  arxivId: string | null;
  citationCount: number | null;
  topics: string[];
  isOpenAccess: boolean;
  /** ONLY populated when the source explicitly provides a legal open-access PDF URL. Never bypasses paywalls. */
  openAccessPdfUrl: string | null;
  sourceUrl: string;
  license: string | null;
}

export interface ConnectorConfigMeta {
  id: ResearchSourceId;
  name: string;
  category: string;
  authMode: 'optional_key' | 'polite_pool_email' | 'public';
  rateLimitNote: string;
  envVars: string[];
  configuredWithCredentials: boolean;
  docsUrl: string;
}

export interface ConnectorSearchParams {
  query: string;
  limit: number;
  page?: number;
  yearFrom?: number;
  yearTo?: number;
  sortBy?: 'relevance' | 'date';
}

export interface ConnectorSearchResult {
  source: ResearchSourceId;
  sourceLabel: string;
  status: 'ok' | 'rate_limited' | 'error';
  latencyMs: number;
  cached: boolean;
  totalEstimate: number | null;
  items: ResearchPaperRecord[];
  error?: string;
}

export interface ServiceHealthReport {
  id: string;
  name: string;
  category: 'core' | 'database' | 'auth' | 'ai' | 'storage' | 'research_api';
  configuration: 'Configured' | 'Optional Key Missing' | 'Partial' | 'Not Configured';
  status: ServiceHealthStatus;
  latencyMs: number | null;
  checkedAt: string;
  details: string;
  error?: string;
}

export interface ResearchConnector {
  meta: ConnectorConfigMeta;
  search: (params: ConnectorSearchParams) => Promise<ConnectorSearchResult>;
  checkHealth: () => Promise<ServiceHealthReport>;
  lookupByDoi?: (doi: string) => Promise<ResearchPaperRecord | null>;
}
