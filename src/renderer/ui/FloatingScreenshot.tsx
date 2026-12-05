import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useReadingMotion } from './motion';

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Interaction =
  | { kind: 'drag'; pointerId: number; start: Point; origin: Point }
  | { kind: 'resize'; pointerId: number; start: Point; origin: Size }
  | null;

type FloatingScreenshotProps = {
  imageDataUrl: string;
  title: string;
  initialPosition: Point;
  zIndex: number;
  onClose: () => void;
  onFocus: () => void;
};

const WINDOW_HEADER_HEIGHT = 38;
const WINDOW_PADDING = 16;

function clampPosition(position: Point): Point {
  return {
    x: Math.max(0, Math.min(position.x, window.innerWidth - 96)),
    y: Math.max(0, Math.min(position.y, window.innerHeight - WINDOW_HEADER_HEIGHT))
  };
}

export function FloatingScreenshot({ imageDataUrl, title, initialPosition, zIndex, onClose, onFocus }: FloatingScreenshotProps) {
  const readingMotion = useReadingMotion();
  const [position, setPosition] = useState(() => clampPosition(initialPosition));
  const [size, setSize] = useState<Size>({ width: 360, height: 240 });
  const [interactionActive, setInteractionActive] = useState(false);
  const interactionRef = useRef<Interaction>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const maxWidth = Math.max(200, Math.min(window.innerWidth * 0.38, 520));
      const maxImageHeight = Math.max(120, Math.min(window.innerHeight * 0.58, 620));
      const ratio = Math.min(maxWidth / image.width, maxImageHeight / image.height, 1);
      const imageWidth = image.width * ratio;
      const imageHeight = image.height * ratio;
      const nextSize = {
        width: Math.max(200, Math.ceil(imageWidth + WINDOW_PADDING)),
        height: Math.max(150, Math.ceil(imageHeight + WINDOW_PADDING + WINDOW_HEADER_HEIGHT))
      };
      setSize(nextSize);
      setPosition((current) => clampPosition(current));
    };
    image.src = imageDataUrl;
  }, [imageDataUrl]);

  useEffect(() => {
    if (!interactionActive) return;

    const onPointerMove = (event: PointerEvent) => {
      const interaction = interactionRef.current;
      if (!interaction || event.pointerId !== interaction.pointerId) return;
      if (interaction.kind === 'drag') {
        setPosition(clampPosition({
          x: interaction.origin.x + event.clientX - interaction.start.x,
          y: interaction.origin.y + event.clientY - interaction.start.y
        }));
        return;
      }

      const container = containerRef.current;
      if (!container) return;
      const left = container.getBoundingClientRect().left;
      const top = container.getBoundingClientRect().top;
      setSize({
        width: Math.max(200, Math.min(interaction.origin.width + event.clientX - interaction.start.x, window.innerWidth - left)),
        height: Math.max(150, Math.min(interaction.origin.height + event.clientY - interaction.start.y, window.innerHeight - top))
      });
    };

    const finishInteraction = (event: PointerEvent) => {
      if (interactionRef.current?.pointerId !== event.pointerId) return;
      interactionRef.current = null;
      setInteractionActive(false);
    };

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', finishInteraction);
    document.addEventListener('pointercancel', finishInteraction);
    return () => {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', finishInteraction);
      document.removeEventListener('pointercancel', finishInteraction);
    };
  }, [interactionActive, size]);

  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) return;
    const bounds = containerRef.current?.getBoundingClientRect();
    if (!bounds) return;
    onFocus();
    interactionRef.current = {
      kind: 'drag',
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: { x: bounds.left, y: bounds.top }
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setInteractionActive(true);
  }

  function startResize(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onFocus();
    interactionRef.current = {
      kind: 'resize',
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: size
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setInteractionActive(true);
  }

  return (
    <motion.div
      ref={containerRef}
      className="floating-screenshot"
      initial={readingMotion.enter}
      animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
      exit={readingMotion.exit}
      transition={readingMotion.transition}
      style={{ left: position.x, top: position.y, width: size.width, height: size.height, zIndex }}
      onPointerDown={onFocus}
    >
      <div className="floating-screenshot-header" onPointerDown={startDrag}>
        <span>{title}</span>
        <button type="button" className="floating-screenshot-close" onClick={onClose} aria-label={`关闭${title}`} title="关闭截图">
          ×
        </button>
      </div>
      <div className="floating-screenshot-content">
        <img src={imageDataUrl} alt={title} draggable={false} />
      </div>
      <div
        className="floating-screenshot-resize-handle"
        onPointerDown={startResize}
        role="presentation"
        title="拖动调整大小"
      />
    </motion.div>
  );
}
