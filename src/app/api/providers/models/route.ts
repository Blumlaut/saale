import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { resolveChatAccess, resolveProjectAccess } from "@/lib/cowork/access";
import { prisma } from "@/lib/db";
import { buildModelRuntime } from "@/lib/pi/models";
import { listSlotModels, MODEL_SLOTS } from "@/lib/pi/model-slots";
import {
  configuredImage,
  configuredImageInput,
  configuredLimits,
} from "@/lib/providers/capabilities";
import { definesProviderModels } from "@/lib/providers/config";
import {
  endpointLimitsByProvider,
  readEndpointRows,
  storedCapabilitiesByProvider,
} from "@/lib/providers/endpoint";

/**
 * GET /api/providers/models. Returns available models based on user's configured providers.
 * ?includeDisabled=true. include disabled models (for settings page)
 * ?sessionId= / ?projectId=. list the project owner's models for a shared chat or project.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const searchParams = request.nextUrl.searchParams;
  let userId = authResult.user.id;
  const sessionId = searchParams.get("sessionId");
  const projectId = searchParams.get("projectId");
  if (sessionId) {
    const access = await resolveChatAccess(userId, sessionId);
    if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
    userId = access.ownerId;
  } else if (projectId) {
    const access = await resolveProjectAccess(userId, projectId);
    if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
    userId = access.ownerId;
  }

  const [{ models, modelRuntime }, endpoints] = await Promise.all([
    buildModelRuntime(userId),
    readEndpointRows({ kind: "user", userId }),
  ]);
  const [classifiers, imageModels] = await Promise.all([
    listSlotModels(modelRuntime, MODEL_SLOTS.decision),
    listSlotModels(modelRuntime, MODEL_SLOTS.image),
  ]);

  // What the user set per model on each endpoint, so the editor can tell an
  // override from an inherited value.
  const storedByProvider = storedCapabilitiesByProvider(endpoints);

  // Load disabled models for the account the list runs on
  const settings = await prisma.appSettings.findUnique({
    where: { userId },
    select: { disabledModels: true },
  });
  const disabledSet = new Set((settings?.disabledModels as string[] | null) ?? []);

  // Filter out disabled models (unless ?includeDisabled=true)
  const includeDisabled = searchParams.get("includeDisabled") === "true";
  const displayModels = includeDisabled
    ? models
    : models.filter((m) => !disabledSet.has(`${m.provider}:${m.id}`));

  // Group by provider, carrying the fields the model pickers render with
  // (thinking badge, image support, context size).
  const byProvider: Record<
    string,
    Array<{
      id: string;
      name: string;
      reasoning: boolean;
      vision: boolean;
      contextWindow: number | undefined;
      maxOutputTokens: number | undefined;
      overrides?: { contextWindow?: number; maxOutputTokens?: number };
    }>
  > = {};

  for (const model of displayModels) {
    const provider = model.provider;
    if (!byProvider[provider]) {
      byProvider[provider] = [];
    }
    const stored = storedByProvider.get(provider) ?? {};
    const overrides = configuredLimits(stored, model.id);
    byProvider[provider]!.push({
      id: model.id,
      name: model.name,
      reasoning: model.reasoning ?? false,
      vision: model.vision,
      // What the user marked on this endpoint, so the list can offer to undo it.
      ...(configuredImage(stored, model.id) === true ? { image: true } : {}),
      ...(configuredImageInput(stored, model.id) === false ? { imageInput: false } : {}),
      contextWindow: "contextWindow" in model ? model.contextWindow : undefined,
      maxOutputTokens: model.maxOutputTokens,
      ...(definesProviderModels(provider) && Object.keys(overrides).length > 0
        ? { overrides }
        : {}),
    });
  }

  const providers = Object.keys(byProvider).map((p) => ({
    id: p,
    name: modelRuntime.getProvider(p)?.name ?? p,
    modelCount: (byProvider[p] ?? []).length,
    // Whether this provider's per-model metadata is Saale's to record, so the
    // settings UI knows where a capability is editable at all.
    modelsConfigurable: definesProviderModels(p),
  }));

  return NextResponse.json({
    providers,
    models: byProvider,
    // Decision models, for the one picker that takes one.
    classifiers,
    // Image models, for the picker that renders pictures.
    imageModels,
    totalModels: displayModels.length,
    disabledModels: Array.from(disabledSet),
    // Per endpoint: the defaults a model's own value falls back to.
    endpointLimits: endpointLimitsByProvider(endpoints),
  });
}
