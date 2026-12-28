/**
 * Machine and note records, scoped to the user who owns them.
 *
 * A machine id is guessable and the credentials behind it are not, so every
 * lookup here carries the owner and the routes share the 404 that says no.
 */

import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import type { InfraMachine } from "./types";

/** The columns a machine list or detail answer carries, with its note count. */
export const MACHINE_SUMMARY_SELECT = {
  id: true,
  name: true,
  host: true,
  port: true,
  username: true,
  authMethod: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { notes: true } },
} satisfies Prisma.InfraMachineSelect;

type MachineSummaryRow = Prisma.InfraMachineGetPayload<{
  select: typeof MACHINE_SUMMARY_SELECT;
}>;

/** A machine as the API returns it. The credentials stay on the server. */
export function toInfraMachine(machine: MachineSummaryRow): InfraMachine {
  return {
    id: machine.id,
    name: machine.name,
    host: machine.host,
    port: machine.port,
    username: machine.username,
    authMethod: machine.authMethod,
    noteCount: machine._count.notes,
    createdAt: machine.createdAt.toISOString(),
    updatedAt: machine.updatedAt.toISOString(),
  };
}

/** One of the user's machines, with the row an update or delete needs. */
export function findUserMachine(machineId: string, userId: string) {
  return prisma.infraMachine.findFirst({ where: { id: machineId, userId } });
}

/** One of the user's machines, for a route that only needs to know it exists. */
export function ownsMachine(machineId: string, userId: string) {
  return prisma.infraMachine.findFirst({
    where: { id: machineId, userId },
    select: { id: true },
  });
}

/**
 * A note of one of the user's machines.
 *
 * The note id is scoped to its machine and the machine to its owner, so neither
 * a guessed note id nor a guessed machine id reaches another user's note.
 */
export async function findOwnedNote(noteId: string, machineId: string, userId: string) {
  const note = await prisma.infraNote.findFirst({
    where: { id: noteId, machineId },
    include: { machine: { select: { userId: true } } },
  });
  if (!note || note.machine.userId !== userId) return null;
  return note;
}

/** The 404 a machine route answers for an id that is not the caller's. */
export function machineNotFound(): NextResponse {
  return NextResponse.json({ error: "Machine not found" }, { status: 404 });
}

/** The 404 a note route answers for an id that is not the caller's. */
export function noteNotFound(): NextResponse {
  return NextResponse.json({ error: "Note not found" }, { status: 404 });
}
