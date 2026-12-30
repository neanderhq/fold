import type { Answers, FieldType, FormSchema } from "./form-schema";

export type SavedForm = {
  id: string;
  draft: FormSchema;
  /** Newer than "draft", with questions that are still incomplete. */
  unfinished: FormSchema | null;
  published: FormSchema | null;
  isPublished: boolean;
  archived: boolean;
  updatedAt: string;
};

export type FormListItem = Pick<SavedForm, "id" | "archived" | "isPublished" | "updatedAt"> & {
  title: string;
  /** What everyone outside sees now. Null while the form is not live. */
  publicTitle: string | null;
  description: string | null;
  hasChanges: boolean;
  createdAt: string;
  responseCount: number;
};

export type FormListPage = { records: FormListItem[]; nextCursor: string | null; total: number; page: number; pageSize: number; counts: FormCounts };
export type FormCounts = { active: number; archived: number };

export type SavedResponse = {
  id: string;
  formId: string;
  schemaSnapshot: FormSchema;
  answers: Answers;
  createdAt: string;
};

export type ResponseColumn = { id: string; label: string; type: FieldType; options: string[]; max?: number };
export type ResponsePage = { records: SavedResponse[]; total: number; page: number; pageSize: number; all: number; columns: ResponseColumn[] };

export type WorkspaceView = {
  user: { id: string; name: string; email: string; image: string | null };
  /** Empty until the owner fills it in. Without a time zone, dates follow each device. */
  workspace: { name: string | null; logo: string | null; timeZone: string | null };
  counts: FormCounts;
};
