/**
 * Frequently asked questions shown on /knowledge-centre/faqs.
 *
 * Single source of truth: the FAQ page renders these exact questions and
 * answers, and the FAQPage structured data is built from the same list,
 * so the schema can never say something the page does not show.
 * Nothing here invents a fee, review, proof point, address or phone
 * number — answers stay within what the site already states.
 */

export const FREQUENTLY_ASKED_QUESTIONS: ReadonlyArray<
  readonly [question: string, answer: string]
> = [
  [
    "When should a society consider redevelopment?",
    "A society can begin with a feasibility review when its building has structural, functional or long-term value concerns. The first step is understanding the property and member priorities, not selecting a developer immediately.",
  ],
  [
    "What information is needed to register a society?",
    "Basic society details, location, member count, building age, property context, current documents and the services required are enough to begin.",
  ],
  [
    "How does NIRMAQ verify developers and professionals?",
    "Public profiles are sourced from public information. A listing is not a NIRMAQ verification or endorsement. Only profiles with an actual NIRMAQ verification status may be presented as verified.",
  ],
  [
    "Does NIRMAQ replace a PMC, architect or legal advisor?",
    "No. NIRMAQ organises requirements, discovery and connections. Societies should still appoint qualified independent professionals for technical and legal advice.",
  ],
  [
    "How are society details protected?",
    "Sensitive documents and contact information should only be shared after permission and an approved introduction. Public listings use limited opportunity information.",
  ],
  [
    "Can developers search opportunities by location and stage?",
    "Developer and PMC accounts can search published society opportunities by keyword and location in the authenticated marketplace. Public registration is currently closed.",
  ],
];

/**
 * FAQPage JSON-LD for the FAQ page (AEO direct-answer prep, Video 6).
 * Built from the same list the page renders, word for word. The page is
 * behind Coming Soon publicly, so this only reaches crawlers when the
 * full site is live again (prerendered body) or in authorised preview.
 */
export function faqPageJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FREQUENTLY_ASKED_QUESTIONS.map(([question, answer]) => ({
      "@type": "Question",
      name: question,
      acceptedAnswer: {
        "@type": "Answer",
        text: answer,
      },
    })),
  };
}
