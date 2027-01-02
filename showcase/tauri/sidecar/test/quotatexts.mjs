// What providers say when a quota or the credit runs out, as gg-ai passes it on (errors and limits tests).
const google = (message) => `Gemini quota exhausted — usage limit reached. Gemini API error (429): ${JSON.stringify({ error: { code: 429, message, status: 'RESOURCE_EXHAUSTED' } }, null, 2)}`;
/** Google AI Studio's free allowance used up. */
export const GOOGLE_FREE = google('You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20');
/** A prepaid Google project with nothing left: the same status, but really out of credit. */
export const GOOGLE_PREPAID = google('Your prepayment credits are depleted. Please go to AI Studio at https://ai.studio/projects to manage your project and billing.');
/** OpenAI with no credit: nearly the same sentence as Google's free allowance. */
export const OPENAI_EMPTY = 'usage limit reached: You exceeded your current quota, please check your plan and billing details.';
