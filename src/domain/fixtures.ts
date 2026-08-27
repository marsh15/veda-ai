import type { AnswerCandidate, Question } from "@/domain/schemas";

const id = (value: string) => `00000000-0000-4000-8000-${value.padStart(12, "0")}`;

const region = (pageIndex: number, x: number, y: number, width: number, height: number, source: "vision-lines" | "gemini-visual" = "vision-lines") => ({
  pageIndex,
  rect: { x, y, width, height },
  source,
  confidence: source === "vision-lines" ? ("high" as const) : ("medium" as const),
});

/** Local, precomputed data for the sample workflow; it is not provider output. */
export const sampleQuestions: Question[] = [
  {
    id: id("1"), ordinal: 1, printedLabel: "Q.1", number: "1", part: null, sharedStem: null,
    text: "State Newton's second law of motion.", effectiveText: "State Newton's second law of motion.", maxMarks: 2,
    sourceRegions: [region(0, 0.08, 0.13, 0.79, 0.07)], confidence: "high", warnings: [],
  },
  {
    id: id("2"), ordinal: 2, printedLabel: "11(a)", number: "11", part: "a", sharedStem: "For the circuit shown, answer both parts.",
    text: "Calculate the current through the resistor.", effectiveText: "For the circuit shown, calculate the current through the resistor.", maxMarks: 3,
    sourceRegions: [region(0, 0.08, 0.38, 0.79, 0.07)], confidence: "high", warnings: [],
  },
  {
    id: id("3"), ordinal: 3, printedLabel: "11(b)", number: "11", part: "b", sharedStem: "For the circuit shown, answer both parts.",
    text: "Explain why the bulb glows.", effectiveText: "For the circuit shown, explain why the bulb glows.", maxMarks: 2,
    sourceRegions: [region(0, 0.08, 0.47, 0.79, 0.07)], confidence: "high", warnings: [],
  },
  {
    id: id("4"), ordinal: 4, printedLabel: "Q.12", number: "12", part: null, sharedStem: null,
    text: "Define acceleration.", effectiveText: "Define acceleration.", maxMarks: 2,
    sourceRegions: [region(0, 0.08, 0.63, 0.79, 0.06)], confidence: "high", warnings: [],
  },
  {
    id: id("5"), ordinal: 5, printedLabel: "Q.13", number: "13", part: null, sharedStem: null,
    text: "Draw a labelled ray diagram for a convex lens.", effectiveText: "Draw a labelled ray diagram for a convex lens.", maxMarks: 4,
    sourceRegions: [region(1, 0.08, 0.12, 0.79, 0.08)], confidence: "high", warnings: ["Diagram expected"],
  },
  {
    id: id("6"), ordinal: 6, printedLabel: "Q.14", number: "14", part: null, sharedStem: null,
    text: "Describe the water cycle.", effectiveText: "Describe the stages of the water cycle.", maxMarks: 5,
    sourceRegions: [region(1, 0.08, 0.36, 0.79, 0.06)], confidence: "high", warnings: [],
  },
];

export const sampleAnswerCandidates: AnswerCandidate[] = [
  {
    id: id("101"), printedLabel: "11 b", normalizedLabel: "11b", transcription: "The bulb glows because the closed circuit allows electric current to flow.",
    visualDescription: null, regions: [region(0, 0.12, 0.12, 0.72, 0.12)], confidence: "high",
  },
  {
    id: id("102"), printedLabel: "(1)", normalizedLabel: "1", transcription: "Force equals mass multiplied by acceleration.",
    visualDescription: null, regions: [region(0, 0.11, 0.35, 0.74, 0.11)], confidence: "high",
  },
  {
    id: id("103"), printedLabel: "Q.11(a)", normalizedLabel: "11a", transcription: "Using I = V/R, the current is 2 amperes.",
    visualDescription: null, regions: [region(0, 0.12, 0.54, 0.72, 0.13)], confidence: "high",
  },
  {
    id: id("104"), printedLabel: "Q.13", normalizedLabel: "13", transcription: "A convex lens ray diagram with principal axis, focal points, and image.",
    visualDescription: "Hand-drawn convex lens with two incident rays and labelled focal points.",
    regions: [region(1, 0.1, 0.12, 0.78, 0.48, "gemini-visual")], confidence: "medium",
  },
  {
    id: id("105"), printedLabel: "Q 14", normalizedLabel: "14", transcription: "Water evaporates due to heat, condenses into clouds, then falls as precipitation.",
    visualDescription: null, regions: [region(1, 0.12, 0.67, 0.72, 0.19)], confidence: "high",
  },
  {
    id: id("106"), printedLabel: "Q.14 continued", normalizedLabel: "14", transcription: "The water returns by collection and the cycle repeats.",
    visualDescription: null, regions: [region(2, 0.12, 0.11, 0.72, 0.14)], confidence: "high",
  },
  {
    id: id("107"), printedLabel: "Q.99", normalizedLabel: "99", transcription: "Extra working for a question not present in this paper.",
    visualDescription: null, regions: [region(2, 0.12, 0.44, 0.72, 0.1)], confidence: "medium",
  },
];

export const SAMPLE_ANSWER_PAGE_COUNT = 3;
