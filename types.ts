import type { DirectFactorizationReport, MasterFactorizationReport } from './utils/factorizationSolvers';

export type Matrix = number[][];

export type ProblemType =
  | 'QUADRATIC_COLLISION'
  | 'INTEGER_FACTORIZATION'
  | 'POLLARD_RHO'
  | 'FERMAT_FACTORIZATION'
  | 'SUBSET_SUM'
  | 'LINEAR_MATRIX'
  | 'DIRECT_MATH_PROOF';

export type FreeModelCategory = 'router' | 'reasoning' | 'math_code' | 'general';

export interface OpenRouterFreeModel {
  id: string;
  name: string;
  provider: string;
  contextLength: number;
  category: FreeModelCategory;
  badgeAr: string;
  descriptionAr: string;
  isCurated?: boolean;
}

export interface ProcessingStep {
  id: string;
  label: string;
  status: 'pending' | 'active' | 'completed' | 'error';
  details?: string;
}

export interface InferenceMetrics {
  integrity: number;   // نسبة نزاهة الاستدلال (0-100)
  consistency: number; // الاتساق (0-100)
  mass: number;        // كتلة الحجة (0-100)
  convergence: number; // التقارب (0-100)
}

export interface SpectralAnalysisResult {
  singularValues: number[];
  conditionNumber: number;
  lllConditionNumber: number; // Condition number of the reduced basis
  orthogonalityDefect: number;
  stiffDirections: number;
  sloppyDirections: number;
}

export interface LLLResult {
  originalBasis: Matrix; // Columns
  reducedBasis: Matrix; // Columns
  shortestVector: number[];
}

export interface ModelingInsights {
  concepts: string[];
  variables: string[];
  causality: string;
  objectiveFunction: string;
  problemType?: ProblemType;
  extractedN?: string | null;
  requiresMatrixInference?: boolean;
  subQuestionsCount?: number;
  asksForCode?: boolean;
  asksForProof?: boolean;
}

export interface SolverResult {
  mode: 'DIRECT_FACTORIZATION' | 'DIRECT_MATH' | 'MATRIX';
  problemType: ProblemType;
  solutionText: string;
  canonicalAnswer?: string;
  explanationText?: string;
  reasoningTrace?: string;
  modelUsed?: string;
  inferenceLatencyMs?: number;
  scientificArticle: string;
  confidence: number;
  vectorX: number[];
  vectorB: number[];
  correctionDelta: number;
  integralityGap: number;
  metrics: InferenceMetrics;
  spectral: SpectralAnalysisResult;
  lll: LLLResult;
  modelingInsights: ModelingInsights;
  subsetDetails?: {
    isSubsetSum: boolean;
    foundSubset: string[];
    target: string;
    residual: string;
    status: 'SAT' | 'UNSAT' | 'APPROX';
  };
  directFactorization?: DirectFactorizationReport;
  masterFactorization?: MasterFactorizationReport;
}

export enum AppState {
  IDLE = 'IDLE',
  ENCODING = 'ENCODING',
  CALCULATING = 'CALCULATING',
  CORRECTING = 'CORRECTING',
  DECODING = 'DECODING',
  COMPLETED = 'COMPLETED',
  ERROR = 'ERROR'
}
