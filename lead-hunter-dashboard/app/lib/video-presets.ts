// The Video studio's preset library: tried and tested prompt pieces, so a person picks
// "Slow push-in" and "Luxury product" from a list instead of writing camera language.
//
//   CAMERA:  how the camera moves in one shot (goes into the video prompt).
//   STYLES:  the look of the whole video (goes into every still and every video prompt,
//            so all shots match).
//   RECIPES: whole ads: a list of shots with a camera move, a length and what happens.
//
// Prompts follow what image-to-video models such as Seedance respond to best: one clear
// subject, one camera move, the motion described plainly, and the look in a few words.
// No brand names, logos or on-screen text are asked for (text is added later as captions).

export type Preset = { id: string; label: string; hint: string; prompt: string };
export type RecipeShot = { camera: string; seconds: number; beat: string; caption: string };
export type Recipe = { id: string; label: string; hint: string; aspect: Aspect; shots: RecipeShot[] };
export type Aspect = "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9";
export const ASPECTS: { id: Aspect; label: string }[] = [
  { id: "9:16", label: "Vertical 9:16 (Reels, TikTok, Shorts)" },
  { id: "1:1", label: "Square 1:1 (Facebook and Instagram feed)" },
  { id: "16:9", label: "Wide 16:9 (YouTube, website)" },
  { id: "3:4", label: "Portrait 3:4" },
  { id: "4:3", label: "Classic 4:3" },
  { id: "21:9", label: "Cinema 21:9" },
];

export const CAMERA: Preset[] = [
  { id: "push_in", label: "Slow push-in", hint: "Calm, premium. The camera glides towards the subject.",
    prompt: "The camera slowly and smoothly pushes in towards the subject, steady dolly move, no shake." },
  { id: "pull_out", label: "Pull-back reveal", hint: "Starts close, pulls back to show the whole scene.",
    prompt: "The camera starts close on the subject and smoothly pulls back to reveal the full scene around it." },
  { id: "orbit", label: "Orbit", hint: "Circles around a product or person. Great for hero shots.",
    prompt: "The camera orbits slowly around the subject in a smooth half circle, keeping it centred and in sharp focus." },
  { id: "crane_up", label: "Crane up", hint: "Rises up and over. Good for buildings and openings.",
    prompt: "The camera rises smoothly upwards like a crane, tilting down slightly to keep the subject in frame." },
  { id: "fpv", label: "FPV fly-through", hint: "Fast drone flight through a space. Energetic tours.",
    prompt: "A fast, fluid FPV drone shot flies forward through the space, banking gently around corners, continuous motion." },
  { id: "tracking", label: "Tracking shot", hint: "Moves alongside a walking person or a moving object.",
    prompt: "The camera tracks sideways alongside the subject at the same speed, smooth gimbal movement." },
  { id: "handheld", label: "Handheld, real", hint: "Natural phone-like movement. Feels like UGC.",
    prompt: "Natural handheld camera with slight, realistic movement, as if filmed on a phone by a person in the room." },
  { id: "static", label: "Locked-off", hint: "Camera stands still, only the subject moves.",
    prompt: "The camera stays completely still on a tripod; only the subject and the light move." },
  { id: "macro", label: "Macro slide", hint: "Very close detail, slow slide. Textures, food, materials.",
    prompt: "Extreme close-up macro shot, the camera slides slowly sideways across fine surface details, shallow depth of field." },
  { id: "dolly_zoom", label: "Dolly zoom", hint: "The 'Vertigo' effect. Dramatic moment.",
    prompt: "Dolly zoom: the camera moves forward while zooming out, the subject stays the same size as the background stretches away." },
  { id: "whip_pan", label: "Whip pan", hint: "Quick swish to the next thing. Good between ideas.",
    prompt: "A quick whip pan sweeps across the scene with motion blur and settles on the subject." },
  { id: "top_down", label: "Top-down", hint: "Straight down from above. Flat lays, desks, plates.",
    prompt: "Overhead top-down shot looking straight down, the camera slowly rotates and descends a little." },
];

export const STYLES: Preset[] = [
  { id: "cinematic", label: "Cinematic commercial", hint: "Polished TV-ad look, rich contrast.",
    prompt: "Cinematic commercial look, shot on a high-end cinema camera, anamorphic lens, rich contrast, soft film grain, professional colour grade." },
  { id: "luxury", label: "Luxury product", hint: "Dark, glossy, gold highlights.",
    prompt: "Luxury product film, dark elegant background, glossy reflections, precise rim light with warm gold highlights, slow and confident." },
  { id: "real_estate", label: "Real estate, golden hour", hint: "Warm, bright, inviting homes.",
    prompt: "High-end real estate film at golden hour, warm sunlight through large windows, bright airy interiors, wide lens, clean lines." },
  { id: "studio_white", label: "Clean studio", hint: "Bright white or light grey studio.",
    prompt: "Clean bright studio, seamless light grey background, soft even light, crisp modern product photography look." },
  { id: "lifestyle", label: "Bright lifestyle", hint: "Real people, daylight, happy.",
    prompt: "Bright natural daylight lifestyle look, real people, genuine moments, soft warm tones, shallow depth of field." },
  { id: "ugc", label: "UGC phone video", hint: "Looks filmed by a customer on a phone.",
    prompt: "Authentic user-generated phone video look, vertical framing, natural indoor light, casual and real, no studio polish." },
  { id: "moody", label: "Moody night", hint: "Neon, rain, deep shadows.",
    prompt: "Moody night look, deep shadows, wet reflective streets, neon and practical lights, teal and amber colour contrast." },
  { id: "tech", label: "Sleek tech", hint: "Futuristic, glass, blue light.",
    prompt: "Sleek futuristic tech look, glass and brushed metal, cool blue and white light, minimal and precise." },
  { id: "house_party", label: "House party, phone footage", hint: "Packed room, phone flashlights, haze. Music video look.",
    prompt: "Raw music video footage filmed on a phone at a packed house party at night, low ceiling, a crowd holding up phones with bright flashlights, " +
      "light haze in the air, warm practical lamps and hard phone light on the performer, real and energetic, slight grain." },
  { id: "performance_stage", label: "Performance, stage lights", hint: "Concert stage, smoke, strong backlight.",
    prompt: "Live performance music video, dark stage, strong coloured backlight and beams cutting through smoke, crowd silhouettes, high contrast, cinematic." },
  { id: "brand_navy_gold", label: "INTRIGUE navy and gold", hint: "Your brand colours: deep navy with warm gold.",
    prompt: "Premium look in deep navy blue (#101d32) and warm gold (#c3a46a) tones, elegant and calm, soft directional light." },
];

export const RECIPES: Recipe[] = [
  { id: "product_hero", label: "Product hero (3 shots, 15 s)", hint: "Show off one product: reveal, detail, hero.", aspect: "1:1", shots: [
    { camera: "pull_out", seconds: 5, beat: "The product sits alone in the light; the scene reveals around it.", caption: "Meet the new standard" },
    { camera: "macro", seconds: 5, beat: "Close detail of the product's best material and finish.", caption: "Every detail matters" },
    { camera: "orbit", seconds: 5, beat: "Hero shot of the product, perfectly lit, centred.", caption: "Order now" },
  ] },
  { id: "real_estate_tour", label: "Property tour (4 shots, 20 s)", hint: "Exterior, living room, kitchen, view.", aspect: "16:9", shots: [
    { camera: "crane_up", seconds: 5, beat: "The front of the house at golden hour, rising up to show the roof and garden.", caption: "Your next home" },
    { camera: "fpv", seconds: 5, beat: "Flying through the open-plan living room towards the windows.", caption: "Light-filled living" },
    { camera: "push_in", seconds: 5, beat: "The kitchen island with fresh flowers, morning light.", caption: "Made for everyday life" },
    { camera: "pull_out", seconds: 5, beat: "From the terrace, the view opens up over the garden and the neighbourhood.", caption: "Book a viewing" },
  ] },
  { id: "service_promo", label: "Service promo (3 shots, 15 s)", hint: "Problem, the service in action, happy result.", aspect: "9:16", shots: [
    { camera: "handheld", seconds: 5, beat: "A business owner looks at a problem on their laptop, frustrated.", caption: "Still doing it the hard way?" },
    { camera: "tracking", seconds: 5, beat: "The team at work, solving it with care and skill.", caption: "We handle it for you" },
    { camera: "push_in", seconds: 5, beat: "The owner smiles at the result, relaxed and confident.", caption: "Get in touch today" },
  ] },
  { id: "social_hook", label: "Scroll-stopper (2 shots, 10 s)", hint: "One surprising moment, then the payoff.", aspect: "9:16", shots: [
    { camera: "whip_pan", seconds: 4, beat: "Something unexpected and eye-catching happens in the first second.", caption: "Wait for it…" },
    { camera: "dolly_zoom", seconds: 6, beat: "The payoff: the subject in its best light.", caption: "Follow for more" },
  ] },
  { id: "ai_film_teaser", label: "AI film teaser (4 shots, 20 s)", hint: "A short cinematic story for a brand.", aspect: "16:9", shots: [
    { camera: "crane_up", seconds: 5, beat: "Establishing shot of a striking location at dawn.", caption: "" },
    { camera: "tracking", seconds: 5, beat: "The main character walks with purpose through the scene.", caption: "" },
    { camera: "dolly_zoom", seconds: 5, beat: "A moment of realisation on the character's face.", caption: "" },
    { camera: "pull_out", seconds: 5, beat: "Wide final shot, the brand's world in full view.", caption: "Coming soon" },
  ] },
  { id: "music_promo", label: "Music promo (3 shots, 30 s)", hint: "You performing your song, lip-synced. Add your song and face photos.", aspect: "9:16", shots: [
    { camera: "handheld", seconds: 10, caption: "", beat: "Wide shot: the artist raps the song in the middle of a packed room, the crowd around him filming on their phones." },
    { camera: "push_in", seconds: 10, caption: "", beat: "Close-up: the artist performs straight into the camera, hand gestures, chains catching the light, the crowd blurred behind." },
    { camera: "handheld", seconds: 10, caption: "", beat: "Low-angle hero shot: the artist raps over the crowd, phone lights all around him, haze in the air." },
  ] },
];

const byId = <T extends { id: string }>(list: T[], id: string) => list.find(item => item.id === id);
export const camera = (id: string) => byId(CAMERA, id) || CAMERA[0];
export const style = (id: string) => byId(STYLES, id) || STYLES[0];
export const recipe = (id: string) => byId(RECIPES, id);
export const isAspect = (value: unknown): value is Aspect => ASPECTS.some(a => a.id === value);

const NO_TEXT = "No words, letters, captions, watermarks or logos in the picture.";

/** The prompt for the still picture a shot starts from (its first frame). */
export function stillPrompt(beat: string, styleId: string, aspect: Aspect): string {
  const frame = aspect === "9:16" || aspect === "3:4" ? "vertical" : aspect === "1:1" ? "square" : "wide";
  return `${beat.trim()} ${style(styleId).prompt} A ${frame} ${aspect} frame, sharp, well composed, one clear subject, photorealistic. ${NO_TEXT}`;
}

/** The most reference photos one video or picture can have. */
export const MAX_PHOTOS = 10;

/**
 * How many pictures a model takes at once, from the makers' documentation (December 2026;
 * OpenRouter does not publish it). `most`: more than this is refused or dropped. `good`:
 * it takes more, but follows only about this many well. Null when it is not known.
 */
export function photoLimit(model: string): { most?: number; good?: number } | null {
  if (/^google\/gemini-2\.5-flash-image/.test(model)) return { good: 3 };
  if (/^google\/gemini-(nano-banana-(2\.1|3)|3(\.\d+)?-(pro|flash|flash-lite)-image)/.test(model)) return { most: 14 };
  if (/^bytedance-seed\/seedream-5-5/.test(model)) return { most: 10 };
  if (/^alibaba\/happywan/.test(model)) return { most: 50 };
  if (/^bytedance\/seedance-2\.5$/.test(model)) return { most: 30 };
  if (/^bytedance\/seedance-2\.0/.test(model)) return { most: 9 };
  if (/^google\/veo-3\.1/.test(model)) return { most: 3 };
  return null;
}

/** Added to a music video shot's motion prompt: the clip follows the song piece it is given. */
export const LIP_SYNC = "The person performs the reference audio: their lips, jaw and breathing match every word of the vocals exactly, " +
  "with natural head movement and hand gestures on the beat. The face stays exactly the face from the reference photos.";

/**
 * A lip-synced clip cannot take its picture as an exact first frame: the video models use
 * either a first frame or references (photos and audio), never both. So the shot's picture
 * is sent as reference image 1, the photos after it (the face, and often clothes, jewellery
 * or a car), and the prompt says what each is.
 */
export const openingFromReference = (photos: number) => "The video opens on the picture in reference image 1: the same person, clothes, place, light and framing. " +
  (photos > 1 ? `The person's face, and any clothes, jewellery, logos and objects, are the ones in reference images 2 to ${photos + 1}. `
    : photos ? "The person's face is the one in reference image 2. " : "");

/** The prompt that animates a still: what moves, how the camera moves, and the look. */
export function motionPrompt(beat: string, cameraId: string, styleId: string): string {
  return `${beat.trim()} ${camera(cameraId).prompt} ${style(styleId).prompt} Keep the subject, faces and products exactly as in the first frame. ` +
    "Smooth, natural motion, realistic physics, no morphing, no on-screen text.";
}
