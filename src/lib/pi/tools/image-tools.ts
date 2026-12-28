/**
 * Image generation and editing.
 *
 * Two tools over whichever image model the account picked: one renders from a
 * prompt, one works from a picture already in the workspace. The bytes are
 * written into the user's workspace and the call returns the path, so the
 * transcript shows the picture through a file card and the model never receives
 * it back as an image block it would pay for.
 */

import { Type } from "typebox";
import { MAX_REFERENCES, renderImage, type RenderImageOptions } from "@/lib/image-render";
import {
  defaultImageSize,
  pickAspectRatio,
  pickImageSize,
  usesPixelSizes,
} from "@/lib/providers/images/sizes";
import { defineStructuredTool, type ToolOutcome } from "./tool-result";

export const GENERATE_IMAGE_TOOL_NAME = "generate_image";
export const EDIT_IMAGE_TOOL_NAME = "edit_image";

/** Which image models take a picture to edit, for the tools that need one. */
export const IMAGE_TOOL_NAMES = [GENERATE_IMAGE_TOOL_NAME, EDIT_IMAGE_TOOL_NAME] as const;

const GENERATED_IMAGE_SCHEMA = Type.Object({
  path: Type.String({ description: "Workspace path of the rendered image." }),
  model: Type.String(),
  provider: Type.String(),
  width: Type.Number(),
  height: Type.Number(),
  /** What the render cost, when the provider reports a price. */
  cost: Type.Optional(Type.Number()),
});

type GeneratedImage = {
  path: string;
  model: string;
  provider: string;
  width: number;
  height: number;
  cost?: number;
};

/**
 * The `size` argument, offering the sizes the model was given.
 *
 * An endpoint renders whatever it is asked for, so the agent gets the model's
 * own list rather than a free string the server would reject or silently round.
 */
function sizeParameter(sizes: readonly string[]) {
  const choices = sizes.join(", ");
  const fallback = defaultImageSize(sizes);
  return Type.Optional(
    Type.String({
      enum: [...sizes],
      description: usesPixelSizes(sizes)
        ? `Resolution as "WxH", one of ${choices}. Omit it for ${fallback}, the model's default.`
        : `Resolution tier, one of ${choices}. Omit it and the model renders at its own size.`,
    }),
  );
}

/**
 * The `aspectRatio` argument, for a model that draws in a chosen frame.
 *
 * A diffusion server behind the OpenAI images API has no such field, so the
 * models that do not take one do not get the argument.
 */
function aspectRatioParameter(aspectRatios: readonly string[]) {
  return Type.Optional(
    Type.String({
      enum: [...aspectRatios],
      description: `Frame the picture as ${aspectRatios.join(", ")}. Omit it to let the model pick.`,
    }),
  );
}

/** The arguments both image tools take beyond their prompt: the frame and the resolution. */
function sizeAndFrameParameters(options: ImageToolOptions) {
  const { sizes, aspectRatios } = options;
  return {
    ...(aspectRatios.length > 0 ? { aspectRatio: aspectRatioParameter(aspectRatios) } : {}),
    size: sizeParameter(sizes),
  };
}

/** A size outside the model's list is not the endpoint's to guess at. */
function chosenSize(sizes: readonly string[], size: string | undefined): string | undefined {
  return pickImageSize(sizes, size) ?? defaultImageSize(sizes);
}

/** One render, in the shape a tool result takes: the value, its sentence, its metadata. */
async function renderToOutcome(
  options: RenderImageOptions,
): Promise<ToolOutcome<GeneratedImage, undefined>> {
  const { image, sentence } = await renderImage(options);
  const { prompt: _prompt, ...value } = image;

  return {
    value,
    text: sentence,
    meta: { _saaleImageMeta: image },
  };
}

/** Render a new picture from a prompt. */
function createGenerateImageTool(userId: string, sessionId: string, options: ImageToolOptions) {
  const { sizes, aspectRatios } = options;
  return defineStructuredTool({
    name: GENERATE_IMAGE_TOOL_NAME,
    label: "Generate Image",
    description:
      "Render an image from a text prompt with the account's image model. The picture is saved " +
      "to the workspace and shown to the user in the chat, and the call returns its path. " +
      "A render takes from seconds to a few minutes, so make one call per picture rather than " +
      "several at once.",
    parameters: Type.Object({
      prompt: Type.String({
        description: "What to render. Describe the subject, style and framing you want.",
      }),
      ...sizeAndFrameParameters(options),
    }),
    outputSchema: GENERATED_IMAGE_SCHEMA,
    execute: async (_toolCallId, params, signal) =>
      renderToOutcome({
        userId,
        sessionId,
        prompt: params.prompt,
        size: chosenSize(sizes, params.size),
        aspectRatio: pickAspectRatio(aspectRatios, params.aspectRatio),
        signal,
        verb: "Rendered",
      }),
  });
}

/**
 * Edit a picture already in the workspace, which is the same endpoint's
 * `/v1/images/edits` call.
 */
function createEditImageTool(userId: string, sessionId: string, options: ImageToolOptions) {
  const { sizes, aspectRatios } = options;
  return defineStructuredTool({
    name: EDIT_IMAGE_TOOL_NAME,
    label: "Edit Image",
    description:
      "Change a picture that is already in the workspace, or combine it with others: the " +
      "account's image model renders a new version from those pictures plus your instructions, " +
      "and the originals stay as they are. The result is saved to the workspace, shown to the " +
      "user, and its path returned. Takes from seconds to a few minutes.",
    parameters: Type.Object({
      images: Type.Array(Type.String(), {
        minItems: 1,
        maxItems: MAX_REFERENCES,
        description:
          "Workspace paths of the pictures to work from, relative to the chat's worktree. One " +
          "picture edits it; two or more combine them, and the model sees them in this order, " +
          'so name them by position in the prompt ("the person from the second picture, in ' +
          'the room from the first"). Read them first if you do not know what they show.',
      }),
      prompt: Type.String({
        description:
          "What to change and what the result should look like. The endpoint keeps the parts " +
          "you do not name.",
      }),
      ...sizeAndFrameParameters(options),
    }),
    outputSchema: GENERATED_IMAGE_SCHEMA,
    execute: async (_toolCallId, params, signal) =>
      renderToOutcome({
        userId,
        sessionId,
        prompt: params.prompt,
        references: params.images,
        size: chosenSize(sizes, params.size),
        aspectRatio: pickAspectRatio(aspectRatios, params.aspectRatio),
        signal,
        verb: "Edited",
      }),
  });
}

/** What the model renders at, and whether it draws in a chosen frame. */
interface ImageToolOptions {
  edit: boolean;
  sizes: readonly string[];
  aspectRatios: readonly string[];
}

/**
 * The image tools this account can use.
 *
 * `edit` needs a model that takes a picture, so a diffusion server told it only
 * answers prompts gets the one tool it can serve.
 */
export function createImageTools(userId: string, sessionId: string, options: ImageToolOptions) {
  const generate = createGenerateImageTool(userId, sessionId, options);
  return options.edit ? [generate, createEditImageTool(userId, sessionId, options)] : [generate];
}
