import type { Answers, FormSchema } from "./form-schema";

export type SavedForm = {
  id: string;
  draft: FormSchema;
  published: FormSchema | null;
  isPublished: boolean;
  archived: boolean;
  updatedAt: string;
};

export type FormListItem = Pick<SavedForm, "id" | "archived" | "isPublished" | "updatedAt"> & {
  title: string;
  createdAt: string;
  responseCount: number;
};

export type FormListPage = { records: FormListItem[]; nextCursor: string | null };

export type SavedResponse = {
  id: string;
  formId: string;
  schemaSnapshot: FormSchema;
  answers: Answers;
  createdAt: string;
};
