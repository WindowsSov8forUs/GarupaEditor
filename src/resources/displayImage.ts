import { type ApplicationUserPurpose, type ResourceRef, type UserResourceDescriptor } from "./contracts";

export type ManagedUserImagePurpose = "display-image" | "card-display-portrait" | "card-light-background";

// Application preferences, deliberately outside the current chart workspace.
// The user's own local display image stays independent from card-derived images.
export const DISPLAY_IMAGE_REF = Object.freeze({ id: "user/application/display-image" }) as ResourceRef;
export const DEFAULT_DISPLAY_IMAGE_REF = Object.freeze({ id: "builtin/ui/home/default-display-image" }) as ResourceRef;
export const CARD_DISPLAY_PORTRAIT_REF = Object.freeze({ id: "user/application/card-display-portrait" }) as ResourceRef;
export const CARD_LIGHT_BACKGROUND_REF = Object.freeze({ id: "user/application/card-light-background" }) as ResourceRef;

export const DISPLAY_IMAGE_DESCRIPTOR: UserResourceDescriptor = Object.freeze({
  ref: DISPLAY_IMAGE_REF, origin: "user", kind: "image", title: "首页与结算展示图片",
  availability: "installed", files: null, catalogObservedAt: null,
  purpose: "display-image", fileName: "display.png",
  logicalPlacement: Object.freeze({ provider: "user", server: null,
    canonicalPath: "application/display-image", identityClass: "user-media" }),
});

export const CARD_DISPLAY_PORTRAIT_DESCRIPTOR: UserResourceDescriptor = Object.freeze({
  ref: CARD_DISPLAY_PORTRAIT_REF, origin: "user", kind: "image", title: "卡牌展示立绘",
  availability: "installed", files: null, catalogObservedAt: null,
  purpose: "card-display-portrait", fileName: "display-portrait.png",
  logicalPlacement: Object.freeze({ provider: "user", server: null,
    canonicalPath: "application/card-display-portrait", identityClass: "user-media" }),
});

export const CARD_LIGHT_BACKGROUND_DESCRIPTOR: UserResourceDescriptor = Object.freeze({
  ref: CARD_LIGHT_BACKGROUND_REF, origin: "user", kind: "image", title: "卡牌轻量模式背景",
  availability: "installed", files: null, catalogObservedAt: null,
  purpose: "card-light-background", fileName: "light-background.png",
  logicalPlacement: Object.freeze({ provider: "user", server: null,
    canonicalPath: "application/card-light-background", identityClass: "user-media" }),
});

export function managedUserImageDescriptor(purpose: ManagedUserImagePurpose): UserResourceDescriptor {
  switch (purpose) {
    case "display-image": return DISPLAY_IMAGE_DESCRIPTOR;
    case "card-display-portrait": return CARD_DISPLAY_PORTRAIT_DESCRIPTOR;
    case "card-light-background": return CARD_LIGHT_BACKGROUND_DESCRIPTOR;
  }
}

export function customCardResourceRef(cardId: string): ResourceRef {
  return Object.freeze({ id: `user/cards/${cardId}` }) as ResourceRef;
}

export function customCardResourceDescriptor(
  cardId: string,
  title: string,
  timestamps?: { readonly addedAt: number; readonly updatedAt: number },
): UserResourceDescriptor {
  return Object.freeze({
    ref: customCardResourceRef(cardId),
    origin: "user",
    kind: "package",
    title,
    availability: "installed",
    files: null,
    catalogObservedAt: null,
    purpose: "custom-card",
    fileName: "card.json",
    ...(timestamps ? { addedAt: timestamps.addedAt, updatedAt: timestamps.updatedAt } : {}),
    logicalPlacement: Object.freeze({
      provider: "user",
      server: null,
      canonicalPath: `cards/${cardId}`,
      identityClass: "user-media",
    }),
  });
}

export function isProtectedUserResource(resourceId: string, purpose: string | undefined): boolean {
  const protectedPurposes: ReadonlySet<string> = new Set<ApplicationUserPurpose>([
    "display-image",
    "card-display-portrait",
    "card-light-background",
    "custom-card",
  ]);
  if (purpose !== undefined && protectedPurposes.has(purpose)) return true;
  return resourceId === DISPLAY_IMAGE_REF.id
    || resourceId === CARD_DISPLAY_PORTRAIT_REF.id
    || resourceId === CARD_LIGHT_BACKGROUND_REF.id
    || resourceId.startsWith("user/cards/");
}
