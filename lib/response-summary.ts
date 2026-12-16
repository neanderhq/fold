import type { FormBlock } from "./form-schema";

export type SummaryQuestion = Pick<FormBlock, "id" | "type" | "label" | "options" | "max">;
export type SummaryCount = {
  question: SummaryQuestion;
  responses: number;
  answered: number;
  average: number | null;
  option_counts: Record<string, number> | null;
};
export type QuestionSummary = { key: string; label: string; type: FormBlock["type"]; responses: number; answered: number; average: number | null; options: { label: string; count: number }[] };

export function formatQuestionSummary({ question, responses, answered, average, option_counts }: SummaryCount): QuestionSummary {
  const labels = question.type === "rating"
    ? Array.from({ length: question.max ?? 5 }, (_, index) => String(index + 1))
    : question.options ?? [];
  return {
    key: JSON.stringify(question), label: question.label, type: question.type, responses, answered, average,
    options: labels.map(label => ({
      label, count: option_counts && Object.hasOwn(option_counts, label) ? option_counts[label] : 0,
    })),
  };
}
