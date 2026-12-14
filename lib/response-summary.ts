import type { FormBlock } from "./form-schema";

export type SummaryQuestion = Pick<FormBlock, "id" | "type" | "label" | "options" | "max">;
export type SummaryCount = {
  question: SummaryQuestion;
  groups: number;
  responses: number;
  answered: number;
  average: number | null;
  option_counts: Record<string, number> | null;
};
export type QuestionSummary = { key: string; label: string; type: FormBlock["type"]; responses: number; answered: number; average: number | null; options: { label: string; count: number }[] };

export function formatQuestionSummaries(rows: SummaryCount[]): QuestionSummary[] {
  return rows.map(({ question, responses, answered, average, option_counts }) => {
    const labels = question.type === "rating"
      ? Array.from({ length: question.max ?? 5 }, (_, index) => String(index + 1))
      : question.options ?? [];
    const counts = new Map(Object.entries(option_counts ?? {}));
    return {
      key: JSON.stringify(question), label: question.label, type: question.type,
      responses, answered, average,
      options: labels.map(label => ({ label, count: counts.get(label) ?? 0 })),
    };
  });
}
