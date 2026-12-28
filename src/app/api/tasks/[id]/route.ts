import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { taskToResponse, buildTaskUpdateData } from "@/lib/tasks/task-api-helpers";
import { withTaskOwner } from "@/lib/tasks/route";

/**
 * GET /api/tasks/[id]. Get a single task
 */
export const GET = withTaskOwner(async ({ task }) => {
  return NextResponse.json({ task: taskToResponse(task) });
});

/**
 * PATCH /api/tasks/[id]. Update a task
 */
export const PATCH = withTaskOwner(async ({ request, id }) => {
  const body = await request.json();

  const updateData = buildTaskUpdateData(body);

  const task = await prisma.task.update({ where: { id }, data: updateData });

  return NextResponse.json({ task: taskToResponse(task) });
});

/**
 * DELETE /api/tasks/[id]. Delete a task
 */
export const DELETE = withTaskOwner(async ({ id }) => {
  await prisma.task.delete({ where: { id } });
  return NextResponse.json({ success: true });
});
