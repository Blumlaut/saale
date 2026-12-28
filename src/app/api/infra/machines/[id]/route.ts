import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { findUserMachine, MACHINE_SUMMARY_SELECT, toInfraMachine } from "@/lib/infra/queries";
import { machineNotFound } from "@/lib/infra/route";

/**
 * GET /api/infra/machines/[id]. Get a single machine
 */
export const GET = withSession<{ id: string }>(async ({ userId, params: { id } }) => {
  const machine = await prisma.infraMachine.findFirst({
    where: { id, userId },
    select: MACHINE_SUMMARY_SELECT,
  });

  if (!machine) return machineNotFound();

  return NextResponse.json({ machine: toInfraMachine(machine) });
});

/**
 * PATCH /api/infra/machines/[id]. Update a machine
 */
export const PATCH = withSession<{ id: string }>(async ({ request, userId, params: { id } }) => {
  const machine = await findUserMachine(id, userId);
  if (!machine) return machineNotFound();

  const body = await request.json();
  const updateData: Record<string, unknown> = {};

  if (body.name !== undefined) updateData.name = body.name;
  if (body.host !== undefined) updateData.host = body.host;
  if (body.port !== undefined) updateData.port = body.port;
  if (body.username !== undefined) updateData.username = body.username;

  if (body.authMethod !== undefined) {
    updateData.authMethod = body.authMethod;
    if (body.authMethod === "key" && body.privateKey) {
      updateData.encryptedKey = encrypt(body.privateKey);
    }
    if (body.authMethod === "password" && body.password) {
      updateData.encryptedPass = encrypt(body.password);
    }
  } else {
    // Keep existing auth method. only update credential if provided
    if (machine.authMethod === "key" && body.privateKey) {
      updateData.encryptedKey = encrypt(body.privateKey);
    }
    if (machine.authMethod === "password" && body.password) {
      updateData.encryptedPass = encrypt(body.password);
    }
  }

  if (body.passPhrase !== undefined) {
    updateData.passPhrase = body.passPhrase ? encrypt(body.passPhrase) : null;
  }

  try {
    const updated = await prisma.infraMachine.update({
      where: { id },
      data: updateData,
    });

    return NextResponse.json({
      machine: {
        id: updated.id,
        name: updated.name,
        host: updated.host,
        port: updated.port,
        username: updated.username,
        authMethod: updated.authMethod,
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message.includes("Unique constraint failed")) {
      return NextResponse.json(
        { error: "A machine with this name already exists" },
        { status: 409 },
      );
    }
    console.error("Failed to update infra machine:", err);
    return NextResponse.json({ error: "Failed to update machine" }, { status: 500 });
  }
});

/**
 * DELETE /api/infra/machines/[id]. Remove a machine and its notes
 */
export const DELETE = withSession<{ id: string }>(async ({ userId, params: { id } }) => {
  const machine = await findUserMachine(id, userId);
  if (!machine) return machineNotFound();

  await prisma.infraMachine.delete({ where: { id } });

  return NextResponse.json({ removed: true, id, name: machine.name });
});
