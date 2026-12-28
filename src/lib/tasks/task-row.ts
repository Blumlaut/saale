/**
 * The columns a task row is read with, whether Prisma or a raw search query
 * returned it. The response mapping and the search source describe the same row.
 */
export interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  dueDate: Date | null;
  tags: string[];
  order: number;
  source: string;
  sourceEmailId: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
