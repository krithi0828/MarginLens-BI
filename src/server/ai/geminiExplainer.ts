import { GoogleGenAI, ThinkingLevel } from '@google/genai';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function generateVerifiedBusinessExplanation(payload: {
  topic:
    | 'pricing_recommendation'
    | 'demand_forecast'
    | 'profitability_summary'
    | 'business_qa'
    | 'smart_business_report';
  currency: string;
  businessName: string;
  verifiedMetrics: Record<string, unknown>;
  userQuestion?: string;
}): Promise<{ explanation: string; usedGemini: boolean; error?: string }> {
  const ai = getGeminiClient();
  if (!ai) {
    return {
      explanation: '',
      usedGemini: false,
      error: 'GEMINI_API_KEY is not configured in server secrets.',
    };
  }

  const systemInstruction =
    'You are an analytical business intelligence assistant for MarginLens BI. ' +
    'CRITICAL RULE: You must ONLY interpret and explain the exact verified numerical outputs provided in the JSON payload. ' +
    'NEVER invent, alter, extrapolate, or fabricate new numerical predictions, accuracy scores, costs, or competitor prices. ' +
    'Explain clearly in plain, executive business language (max 4 concise paragraphs or 5 short bullets): ' +
    '(1) why the verified recommendation/forecast occurred, (2) key drivers, (3) profitability impact, and (4) explicit data limitations or uncertainty.';

  const prompt = [
    `Business: ${payload.businessName} (Currency: ${payload.currency})`,
    `Context: ${payload.topic}`,
    payload.userQuestion ? `User Question: ${payload.userQuestion}` : '',
    `Verified Model & Database Outputs (DO NOT MODIFY NUMBERS):\n${JSON.stringify(payload.verifiedMetrics, null, 2)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
    const text = (response.text ?? '').trim();
    return {
      explanation: text,
      usedGemini: true,
    };
  } catch (err: any) {
    console.error('Gemini API explanation failed:', err);
    return {
      explanation: '',
      usedGemini: false,
      error: err?.message || 'Gemini API request failed.',
    };
  }
}
