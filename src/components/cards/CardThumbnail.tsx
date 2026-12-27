import {
  getAttributeSprite,
  getBandMarkSprite,
  getRarityFrameSprite,
  getStarSprite,
} from "../../cards/cardDisplayMeta";
import type { CardAttribute, CardBand, CardRarity, CardVariant } from "../../cards/manifest";
import { OriginalSprite } from "../OriginalUi";
import "./cards.css";

export interface CardThumbnailProps {
  readonly artUrl: string | null;
  readonly alt?: string;
  readonly rarity: CardRarity;
  readonly attribute: CardAttribute;
  readonly band: CardBand;
  readonly customBandEmblemUrl?: string | null;
  readonly variant: CardVariant;
  readonly size?: number;
  readonly isDisplayCard?: boolean;
  readonly isLightBackgroundCard?: boolean;
  readonly badgeValue?: number | null;
  readonly statusText?: string | null;
}

/**
 * Renders the authentic 180×180 CardThumbnail layer stack using `menuUiAtlas.json` sprites.
 * Coordinates align with reverse `card-face-and-thumbnail-10-2-4/README.md` (Y-up NGUI -> CSS top-left).
 */
export function CardThumbnail({
  artUrl,
  alt = "",
  rarity,
  attribute,
  band,
  customBandEmblemUrl = null,
  variant,
  size = 132,
  isDisplayCard = false,
  isLightBackgroundCard = false,
  badgeValue = null,
  statusText = null,
}: CardThumbnailProps) {
  const scale = size / 180;
  const frameSprite = getRarityFrameSprite(rarity, attribute);
  const starSprite = getStarSprite(variant);
  const attributeSprite = getAttributeSprite(attribute);
  const bandSprite = getBandMarkSprite(band);
  const starSize = 38 * 0.8; // 30.4
  const attrSize = 50 * 0.9; // 45

  return (
    <div className="card-thumbnail-root" style={{ width: size, height: size }}>
      <div className="card-thumbnail-stage" style={{ transform: `scale(${scale})` }}>
        {artUrl && (
          <img
            className="card-thumbnail-art"
            data-optional-image=""
            src={artUrl}
            alt={alt}
            draggable={false}
            decoding="async"
            referrerPolicy="no-referrer"
          />
        )}
        {/* frame: (0, 0), 180×180 */}
        <OriginalSprite
          atlas="menu"
          sprite={frameSprite}
          spriteType={0}
          className="card-thumbnail-layer"
          style={{ left: 0, top: 0, width: 180, height: 180 }}
        />
        {/* rarityStar: (-70, -75) stepping +26 upward, 38×38 × 0.8 */}
        {Array.from({ length: rarity }, (_, idx) => {
          const cx = 90 - 70;
          const cy = 90 - (-75 + idx * 26);
          return (
            <OriginalSprite
              key={idx}
              atlas="menu"
              sprite={starSprite}
              spriteType={0}
              className="card-thumbnail-layer"
              style={{
                left: cx - starSize / 2,
                top: cy - starSize / 2,
                width: starSize,
                height: starSize,
              }}
            />
          );
        })}
        {/* bandLogo: (-66, 64), 44×50 */}
        {bandSprite ? (
          <OriginalSprite
            atlas="menu"
            sprite={bandSprite}
            spriteType={0}
            className="card-thumbnail-layer"
            style={{ left: 90 - 66 - 22, top: 90 - 64 - 25, width: 44, height: 50 }}
          />
        ) : customBandEmblemUrl ? (
          <img
            src={customBandEmblemUrl}
            alt=""
            draggable={false}
            className="card-thumbnail-layer"
            style={{ left: 90 - 66 - 20, top: 90 - 64 - 20, width: 40, height: 40, objectFit: "contain" }}
          />
        ) : null}
        {/* attribute: (65, 65), 50×50 × 0.9 */}
        <OriginalSprite
          atlas="menu"
          sprite={attributeSprite}
          spriteType={0}
          className="card-thumbnail-layer"
          style={{
            left: 90 + 65 - attrSize / 2,
            top: 90 - 65 - attrSize / 2,
            width: attrSize,
            height: attrSize,
          }}
        />
        {badgeValue !== null && (
          <div className="card-thumbnail-param">
            <OriginalSprite
              atlas="menu"
              sprite="bg_thumb_parameter"
              scale={1}
              spriteType={1}
              className="card-thumbnail-param-bg"
              style={{ width: 112, height: 29 }}
            />
            <span className="card-thumbnail-param-text">{badgeValue}</span>
          </div>
        )}
        {statusText && (
          <div className="card-thumbnail-status">
            <OriginalSprite
              atlas="menu"
              sprite="label_round_pink"
              scale={1}
              spriteType={1}
              className="card-thumbnail-status-bg"
              style={{ width: 96, height: 28 }}
            />
            <span className="card-thumbnail-status-text">{statusText}</span>
          </div>
        )}
      </div>
      {!statusText && (isDisplayCard || isLightBackgroundCard) && (
        <div className="card-thumbnail-badges">
          {isDisplayCard && <span className="card-status-badge is-display">当前展示图片</span>}
          {isLightBackgroundCard && <span className="card-status-badge is-light-bg">当前轻量背景</span>}
        </div>
      )}
    </div>
  );
}
