/**
 * The image model the agent renders with.
 *
 * A pick is stored per account and falls back to the instance default. Nothing
 * is auto-picked: without a model the `generate_image` tool is left out of the
 * session altogether, so an image is never generated (and billed) for a user who
 * never chose one.
 */

import type { ImageApi, ImageModel } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { prisma } from "@/lib/db";
import { configuredImageSizes, parseModelCapabilityMap } from "@/lib/providers/capabilities";
import { readEndpointRows } from "@/lib/providers/endpoint";
import type { SessionBuildContext } from "@/lib/session-context";
import {
  DEFAULT_IMAGE_SIZES,
  IMAGE_ASPECT_RATIOS,
  IMAGE_SIZE_TIERS,
} from "@/lib/providers/images/sizes";
import { MODEL_SLOTS, parseSlotModelPick, slotModel, type SlotModelPick } from "./model-slots";
import { buildModelRuntime } from "./models";
import { OPENAI_IMAGES_API } from "@/lib/providers/images/openai-images";

/** The instance default, for an account that has not picked one. */
export async function readInstanceImageModel(
  ctx?: SessionBuildContext,
): Promise<SlotModelPick | null> {
  const admin = ctx
    ? await ctx.adminSettings()
    : await prisma.adminSettings.findUnique({
        where: { id: "global" },
        select: { imageModel: true },
      });
  return parseSlotModelPick(admin?.imageModel);
}

/** The image model that governs one account: its own pick, else the instance default. */
export async function resolveImageModel(
  userId: string,
  ctx?: SessionBuildContext,
): Promise<SlotModelPick | null> {
  const settings = ctx
    ? await ctx.appSettings()
    : await prisma.appSettings.findUnique({
        where: { userId },
        select: { imageModel: true },
      });
  return parseSlotModelPick(settings?.imageModel) ?? (await readInstanceImageModel(ctx));
}

/**
 * The resolutions a model renders at, as the admin recorded them for it.
 *
 * A render without a size is whatever the endpoint picks on its own, which for
 * a diffusion server is far below the resolution the model was trained on. The
 * list belongs to the model rather than to the account: it describes what that
 * endpoint can render, and the agent picks one of the entries per request.
 *
 * Model metadata is recorded on the endpoint row, which an admin owns, so a
 * model Pi serves from its own catalog has no list of its own and falls back to
 * the default.
 */
export async function resolveModelImageSizes(
  options: { userId: string; provider: string; modelId: string },
  ctx?: SessionBuildContext,
): Promise<string[]> {
  // The row an admin recorded the model on is a global one, so this reads both
  // scopes the way the runtime does: the account's own row, else the instance's.
  const rows =
    ctx && ctx.userId === options.userId
      ? await ctx.endpointRows()
      : await readEndpointRows({ kind: "user", userId: options.userId });
  const row = rows.find((endpoint) => endpoint.provider === options.provider);
  const recorded = row
    ? configuredImageSizes(parseModelCapabilityMap(row.modelCapabilities), options.modelId)
    : undefined;

  return recorded ?? [...DEFAULT_IMAGE_SIZES];
}

/**
 * What this account can do with images.
 *
 * `edit` comes from the model definition's `input`, which the endpoint's own
 * settings decide for a custom model: a diffusion server that serves no
 * `/v1/images/edits` is marked as taking a prompt alone.
 */
export interface ImageCapabilities {
  generate: boolean;
  edit: boolean;
  /** The resolutions the model renders at, the first one being the default. */
  sizes: string[];
  /** The frames a hosted model draws in; empty for a diffusion server. */
  aspectRatios: string[];
}

/** Nobody picked an image model: nothing to render at, nothing to edit with. */
function noImageModel(): ImageCapabilities {
  return { generate: false, edit: false, sizes: [...DEFAULT_IMAGE_SIZES], aspectRatios: [] };
}

/**
 * Resolve what the account's image model can do.
 *
 * Takes the runtime a caller already has, since a session build has one; a
 * caller without one builds it here, and only when a model is picked.
 */
export async function resolveImageCapabilities(
  userId: string,
  runtime?: ModelRuntime,
  ctx?: SessionBuildContext,
): Promise<ImageCapabilities> {
  const pick = await resolveImageModel(userId, ctx);
  if (!pick) return noImageModel();

  const modelRuntime = runtime ?? (await buildModelRuntime(userId, ctx)).modelRuntime;
  const model = slotModel(modelRuntime, MODEL_SLOTS.image, pick);
  if (!model || model.type !== "image") {
    console.error(`The configured image model is not in the catalog: ${pick.provider}/${pick.id}`);
    return noImageModel();
  }

  // A hosted model takes a tier and a frame; the OpenAI images API takes pixels.
  if (model.api !== OPENAI_IMAGES_API) {
    return {
      generate: true,
      edit: model.input.includes("image"),
      sizes: [...IMAGE_SIZE_TIERS],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
    };
  }

  return {
    generate: true,
    edit: model.input.includes("image"),
    sizes: await resolveModelImageSizes(
      {
        userId,
        provider: pick.provider,
        modelId: pick.id,
      },
      ctx,
    ),
    aspectRatios: [],
  };
}

/** The model to call, with the runtime whose credentials it needs. */
export interface ResolvedImageModel {
  runtime: ModelRuntime;
  model: ImageModel<ImageApi>;
  pick: SlotModelPick;
}

/**
 * Resolve the account's image model against its own providers.
 *
 * @returns The model, or null when nothing is picked or Pi has no such model in
 *   this account's catalog.
 */
export async function loadImageModel(userId: string): Promise<ResolvedImageModel | null> {
  const pick = await resolveImageModel(userId);
  if (!pick) return null;

  const { modelRuntime } = await buildModelRuntime(userId);
  const model = slotModel(modelRuntime, MODEL_SLOTS.image, pick);
  if (!model || model.type !== "image") {
    console.error(`The configured image model is not in the catalog: ${pick.provider}/${pick.id}`);
    return null;
  }
  return { runtime: modelRuntime, model, pick };
}
