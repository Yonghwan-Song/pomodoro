import { axiosInstance } from '../axios-and-error-handling/axios-instances';
import { RESOURCE } from '../constants';

/**
 * ============================================================================
 * 🧪 A/B Experiment Variant Result Interface
 * ============================================================================
 *
 * Holds the LLM generation result, execution status, and audit metadata
 * for an individual variant: Variant A (Baseline) or Variant B (EDA + CoT).
 */
export interface ExperimentVariant {
  /**
   * Status of report generation
   * - 'success': The LLM call succeeded and the markdown text was parsed successfully.
   * - 'failed': Generation failed due to network errors, timeouts, token limits, or parsing errors.
   */
  status: 'success' | 'failed';

  /**
   * The final generated Korean Markdown report string
   * - Rendered on the frontend using ReactMarkdown.
   * - If no sessions exist for the period, contains a fixed fallback notice.
   */
  report: string;

  /**
   * Error message displayed to the user if generation failed (null on success)
   */
  error: string | null;

  /**
   * The specific prompt version used to generate this variant
   * - Variant A: Baseline narrative prompt version (e.g. 'v4.0.0')
   * - Variant B: EDA statistical lens and CoT analytical prompt version (e.g. 'eda-grounded-1.1.0')
   */
  promptVersion: string;

  /**
   * SHA-256 hash of the input dataset fed into this variant
   * - Serves as an integrity checksum ensuring that the report was generated from unchanged input data.
   */
  inputHash: string;
}

/**
 * ============================================================================
 * 🔬 Weekly Report A/B Research Lab Experiment Data Bundle (WeeklyExperiment)
 * ============================================================================
 *
 * [Concept & Purpose]
 * Evaluates which of two distinct prompt strategies and data representations
 * (Variant A vs Variant B) produces deeper, more actionable weekly productivity insights
 * from the exact same focus sessions. Bundles the complete execution environment,
 * input datasets, prompts, generated outputs, and LLM call logs/token receipts.
 */
export interface WeeklyExperiment {
  /**
   * Type discriminator tag (Discriminated Union)
   * - Identifies this response as an A/B research experiment rather than a standard weekly report.
   */
  kind: 'weekly-ab-experiment';

  /**
   * Experiment metadata, parameters, and generated report summaries
   */
  result: {
    /**
     * Unique identifier assigned to this single experiment run (UUID v4)
     * - Used as the lookup key for deep-link sharing (`?experiment=<id>`)
     *   and the "Saved Runs" dropdown selector.
     */
    id: string;

    /**
     * Overall A/B experiment pipeline protocol version (e.g. 'ab-1.1.0')
     */
    version: string;

    /**
     * Timestamp when the experiment was executed and results produced (ISO 8601 string)
     */
    createdAt: string;

    /**
     * Time period analyzed in the experiment
     */
    period: {
      /** Week start date (Monday, YYYY-MM-DD) */
      startDateKst: string;
      /** Week end date inclusive (Sunday, YYYY-MM-DD) */
      endDateInclusiveKst: string;
      /** Reference timezone (defaults to 'Asia/Seoul') */
      timezone: string;
    };

    /**
     * LLM model name used for report generation
     * - e.g. 'gemini-3.5-flash-lite', 'gemini-2.5-flash'
     */
    model: string;

    /**
     * LLM sampling temperature parameter (0.0 to 2.0)
     *
     * [Concept]
     * - Controls creativity vs determinism in token selection.
     * - Near 0.0: Strict, deterministic, and conservative. Selects only highest-probability tokens (best for math/code/factual reporting).
     * - 1.0 or higher: Highly creative and diverse, but increases the risk of hallucination.
     * - Set to 0.4: Calibrated balance that stays firmly grounded in empirical session data while ensuring natural, articulate phrasing.
     */
    temperature: number;

    /**
     * SHA-256 fingerprint of the raw timer sessions and segment records
     * - Guarantees data immutability and reproducibility when verifying or re-evaluating the run.
     */
    sourceSnapshotHash: string;

    /**
     * Algorithm version for initial session duration and pause aggregations
     */
    calculationVersion: string;

    /**
     * Version of the EDA (Exploratory Data Analysis) algorithm used for Variant B
     * - Covers quantiles (P25/Median/P75/P90), pause bin distributions, retention rates, and factor decomposition formulas.
     */
    edaVersion: string;

    /**
     * Indicates whether this experiment was successfully persisted into the PostgreSQL DB
     * (`weekly_report_snapshots` table, `weekStart = ab:<id>`)
     */
    saved: boolean;

    /**
     * Visual column display order on the UI (e.g. ['A', 'B'] or ['B', 'A'])
     *
     * [Blind Evaluation Mechanism]
     * - If users know "Left is A (baseline) and Right is B (advanced)", cognitive bias skews evaluation.
     * - The backend randomly shuffles this array with a 50% probability so the frontend renders columns blindly.
     */
    displayOrder: ('A' | 'B')[];

    /**
     * Individual generation results and cards for Variant A and Variant B
     */
    variants: {
      /** Variant A: Baseline narrative report */
      A: ExperimentVariant;
      /** Variant B: EDA statistical lens and CoT analytical report */
      B: ExperimentVariant;
    };
  };

  /**
   * The input datasets fed to the LLM as source context
   * - A: Standard normalized dataset (totals, categories, time slot breakdowns, session storylines)
   * - B: Standard dataset augmented with EDA statistical metrics
   * - Inspected in "View Analysis Details" and included in JSON export.
   */
  inputs: { A: unknown; B: unknown };

  /**
   * Full system and user prompts dispatched to the LLM
   * - A: FREE_REPORT_SYSTEM_PROMPT (Productivity coach persona, baseline narrative guidelines)
   * - B: EDA_REPORT_SYSTEM_PROMPT (Data scientist persona, macro EDA to micro session grounding guidelines)
   */
  prompts: { A: string; B: string };

  /**
   * Raw HTTP call history and token consumption receipts with the Gemini API
   *
   * [Item Structure]
   * - stage: Generation phase ('analysis', 'synthesis', etc.)
   * - prompt: Assembled prompt string sent to the model
   * - response: Raw response text returned from the model
   * - usage: Token consumption accounting
   *   - inputTokens: Prompt tokens sent
   *   - outputTokens: Completion tokens generated
   *   - totalTokens: Total tokens consumed (billing basis)
   */
  calls: { A: unknown[]; B: unknown[] };
}

/**
 * ============================================================================
 * 📡 API Request Functions (Client <-> Backend)
 * ============================================================================
 */

/**
 * [Execute & Generate New Experiment Run]
 * Dispatched when the user selects a date range and clicks "Run Comparison".
 *
 * [Backend Lifecycle]
 * 1. Fetches raw session data for the specified 7-day range plus 4 prior baseline weeks.
 * 2. Assembles Variant A and Variant B datasets.
 * 3. Invokes the Gemini API concurrently for both variants at temperature 0.4.
 * 4. Persists the complete `WeeklyExperiment` into `weekly_report_snapshots` under `weekStart = 'ab:<id>'`.
 * 5. Returns the experiment bundle to render side-by-side in the UI.
 *
 * @param startDate Week start date (YYYY-MM-DD, e.g. '2026-10-26')
 * @param endDate Week end date inclusive (YYYY-MM-DD, e.g. '2026-11-01')
 * @param signal Optional AbortSignal for request cancellation
 * @returns The newly executed and persisted experiment bundle
 */
export async function createWeeklyExperiment(
  startDate: string,
  endDate: string,
  signal?: AbortSignal,
): Promise<WeeklyExperiment> {
  return (
    await axiosInstance.post<WeeklyExperiment>(
      `${RESOURCE.AI_REPORT}/weekly/experiments`,
      { startDate, endDate },
      { signal },
    )
  ).data;
}

/**
 * [Load Cached Experiment Snapshot]
 * Dispatched on deep-link navigation (`?experiment=<id>`) or when selecting a previous run from the dropdown.
 *
 * [Difference from createWeeklyExperiment]
 * - `createWeeklyExperiment`: Calls the Gemini API, generates new text, and saves a new record (incurs LLM cost).
 * - `loadWeeklyExperiment`: Never calls the LLM! Instantly retrieves the existing experiment snapshot from
 *   `weekly_report_snapshots` (`weekStart = 'ab:<id>'`) in PostgreSQL (zero LLM cost, instant response).
 *
 * @param id Unique experiment identifier (UUID v4)
 * @param signal Optional AbortSignal for request cancellation
 * @returns The pre-existing experiment bundle retrieved from the database
 */
export async function loadWeeklyExperiment(
  id: string,
  signal?: AbortSignal,
): Promise<WeeklyExperiment> {
  return (
    await axiosInstance.get<WeeklyExperiment>(
      `${RESOURCE.AI_REPORT}/weekly/experiments/${encodeURIComponent(id)}`,
      { signal },
    )
  ).data;
}
