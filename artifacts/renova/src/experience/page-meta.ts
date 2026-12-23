/**
 * Per-page search titles and descriptions (nirmaq.in).
 *
 * The site is a single-page app, so every route serves the same
 * index.html. Without this, Google sees the same bare "NIRMAQ" title
 * on every page. The Router applies getPageMeta on every navigation:
 * document.title, the meta description, and the canonical URL.
 *
 * Titles use only words Aditi has already used for the site —
 * "Redevelopment, Reimagined" is the site's own line — and the
 * descriptions are the pages' own opening lines. Nothing here invents
 * a tagline, a claim, or a figure.
 *
 * Open Graph: every route shares the site's one OG image
 * (renova-hero-tower-44.webp) — no per-section OG image exists, so none
 * is invented. ogType is "website" for every route (no Article pages).
 * The build-time prerender (scripts/prerender-meta.mjs) uses the same
 * table, so crawlers that do not run JavaScript see per-route tags too.
 */

import {
  COMING_SOON_HEADLINE,
  COMING_SOON_SUPPORTING_HEADLINE,
  isAdminWorkspacePath,
  type SiteMode,
} from "../site-mode.ts";

export const SITE_TITLE = "NIRMAQ | Redevelopment, Reimagined";

export const SITE_DESCRIPTION =
  "NIRMAQ connects Mumbai housing societies, developers, PMCs, architects and professionals to make redevelopment simpler and better connected.";

export const SITE_OG_IMAGE =
  "https://nirmaq.in/renova-hero-tower-44.webp";

export type PageMeta = {
  title: string;
  description: string;
  /** Open Graph image. Defaults to SITE_OG_IMAGE — the site's only OG image. */
  ogImage?: string;
  /** Open Graph type. Defaults to "website". */
  ogType?: string;
  /** Robots directive. Defaults to "index, follow" for known public routes. */
  robots?: string;
};

const PAGE_META: Record<string, PageMeta> = {
  "/": { title: SITE_TITLE, description: SITE_DESCRIPTION },
  "/societies": {
    title: "NIRMAQ | For Housing Societies",
    description:
      "Redevelopment guidance for Mumbai housing societies — understand your building's potential, prepare your documents, and meet the right developer.",
  },
  "/societies/how-it-works": {
    title: "NIRMAQ | How It Works for Societies",
    description:
      "How redevelopment works for your society, step by step — from the first feasibility look to the detailed study.",
  },
  "/developers": {
    title: "NIRMAQ | For Developers",
    description:
      "Find the right housing society redevelopment opportunities in Mumbai, and meet societies ready to talk.",
  },
  "/professionals": {
    title: "NIRMAQ | For Professionals",
    description:
      "PMCs, architects, advocates and redevelopment professionals — find the right opportunities in Mumbai.",
  },
  // Descriptions below are the pages' own opening lines (intro copy in
  // src/App.tsx), checked 29 Nov 2026 against each page before merging.
  "/professionals/pmcs": {
    title: "NIRMAQ | Project Management Consultants",
    description:
      "Connect with project management consultants experienced in feasibility, tendering, evaluation, execution monitoring and society communication.",
  },
  "/professionals/architects": {
    title: "NIRMAQ | Architects",
    description:
      "Find architects who combine planning knowledge, design quality and practical coordination for Mumbai redevelopment projects.",
  },
  "/professionals/legal": {
    title: "NIRMAQ | Legal Professionals",
    description:
      "Connect with legal professionals experienced in society title, conveyance, tender safeguards, development agreements and member rights.",
  },
  "/professionals/others": {
    title: "NIRMAQ | Other Professionals",
    description:
      "Find the technical, financial and coordination support needed for clearer decisions and stronger project delivery.",
  },
  "/ecosystem": {
    title: "NIRMAQ | Ecosystem",
    description:
      "The NIRMAQ ecosystem — housing societies, developers, PMCs, architects and professionals, better connected.",
  },
  "/feasibility-check": {
    title: "NIRMAQ | Feasibility Check",
    description:
      "Society details form — tell NIRMAQ about your housing society, its location, members and documents. No figures, no promises; the detailed feasibility study is done by the NIRMAQ team.",
  },
  "/societies/intake-form": {
    title: "NIRMAQ | Society Intake Form",
    description:
      "Tell NIRMAQ about your building in plain English — society, plot, flats and carpet-area details the team uses to start your feasibility study.",
  },
  "/societies/documents": {
    title: "NIRMAQ | Feasibility Documents",
    description:
      "The eight documents NIRMAQ needs from your society before feasibility preparation can start — prepare each one and send the checklist to the NIRMAQ team.",
  },
  "/feasibility-dashboard": {
    title: "NIRMAQ | Feasibility Dashboard",
    description:
      "Your society's feasibility dashboard — property and society details, documents, members and carpet areas, in one place. The NIRMAQ team reviews every record sent.",
  },
  "/get-started": {
    title: "NIRMAQ | Get Started",
    description:
      "Start with your role — housing society, developer, PMC or professional — and see plainly what happens next on NIRMAQ.",
  },
  "/knowledge-centre": {
    title: "NIRMAQ | Knowledge Centre",
    description:
      "Plain-language guidance for committees, developers and professionals navigating Mumbai redevelopment.",
  },
  "/knowledge-centre/redevelopment-guide": {
    title: "NIRMAQ | Redevelopment Guide",
    description:
      "Use this guide to understand the major decisions, documents and safeguards across the redevelopment lifecycle.",
  },
  "/knowledge-centre/society-process": {
    title: "NIRMAQ | Society Process",
    description:
      "Understand the sequence of member communication, resolutions, professional appointments and project decisions.",
  },
  "/knowledge-centre/developer-selection": {
    title: "NIRMAQ | Developer Selection",
    description:
      "A strong selection process tests capability, financial strength, design quality, terms and execution safeguards.",
  },
  "/knowledge-centre/dcpr-2034": {
    title: "NIRMAQ | DCPR 2034 Guide",
    description:
      "DCPR 2034 for Mumbai housing societies — the regulations that shape redevelopment, in plain language.",
  },
  "/knowledge-centre/faqs": {
    title: "NIRMAQ | Frequently Asked Questions",
    description:
      "Answers to common questions housing societies, developers and professionals ask about redevelopment in Mumbai.",
  },
  "/contact": {
    title: "NIRMAQ | Contact",
    description:
      "Talk to the NIRMAQ team about your society's redevelopment — enquiries, feasibility, and guidance.",
  },
  // Legal pages are owner/counsel drafts with placeholders (see
  // PrivacyPages.tsx): noindex until final, then flip to index and
  // restore them to sitemap.xml.
  "/privacy": {
    title: "NIRMAQ | Privacy Policy",
    description:
      "How NIRMAQ handles enquiry, account and society information, and how to file a privacy request.",
    robots: "noindex, follow",
  },
  "/privacy/request": {
    title: "NIRMAQ | File a Privacy Request",
    description:
      "Ask NIRMAQ to show, correct or delete the personal data it holds about you — the team reviews every request.",
  },
  "/terms": {
    title: "NIRMAQ | Terms of Use",
    description:
      "The terms that apply when housing societies, developers and professionals use the NIRMAQ website.",
    robots: "noindex, follow",
  },
  "/grievance": {
    title: "NIRMAQ | Grievance Redressal",
    description:
      "How to raise a concern or grievance with NIRMAQ about the website or your information.",
    robots: "noindex, follow",
  },
  // Interim registration pages: real titles, noindex until registration opens.
  "/join": {
    title: "NIRMAQ | Join NIRMAQ",
    description:
      "Registration is currently closed — the NIRMAQ team makes introductions. Tell the team about your organisation to start.",
    robots: "noindex, follow",
  },
  "/join/developer": {
    title: "NIRMAQ | Developer Registration",
    description:
      "Developer registration is currently closed — share your organisation and redevelopment experience with the NIRMAQ team.",
    robots: "noindex, follow",
  },
  "/join/pmc": {
    title: "NIRMAQ | PMC Registration",
    description:
      "PMC registration is currently closed — share your practice credentials and service areas with the NIRMAQ team.",
    robots: "noindex, follow",
  },
  "/join/architect": {
    title: "NIRMAQ | Architect Registration",
    description:
      "Architect registration is currently closed — share your practice, specialisation and Mumbai project portfolio with the NIRMAQ team.",
    robots: "noindex, follow",
  },
  "/regulations": {
    title: "NIRMAQ | Regulations",
    description:
      "The regulations that shape housing society redevelopment in Mumbai, in plain language.",
  },
  "/about": {
    title: "NIRMAQ | About",
    description:
      "About NIRMAQ — an independent redevelopment consultant connecting Mumbai housing societies, developers, PMCs and professionals.",
  },
  "/success-stories": {
    title: "NIRMAQ | Success Stories",
    description:
      "How NIRMAQ documents redevelopment journeys — the challenge, the people, the process and the community outcome, from society, developer and professional perspectives.",
  },
};

/**
 * The search title and description for a route. Unknown routes get the site
 * default — never an empty title.
 *
 * In COMING_SOON mode every restricted public route describes only the
 * Coming Soon page. The homepage remains indexable as the brand's temporary
 * public face; restricted routes are noindex so their full-site titles and
 * descriptions do not keep presenting pages visitors cannot open. The
 * authorised workspace remains noindex in both modes.
 */
export function getPageMeta(
  pathname: string,
  mode: SiteMode = "LIVE",
): PageMeta {
  if (pathname.startsWith("/preview/")) {
    return {
      title: "NIRMAQ | Coming Soon",
      description: `${COMING_SOON_HEADLINE} ${COMING_SOON_SUPPORTING_HEADLINE}`,
      ogImage: SITE_OG_IMAGE,
      ogType: "website",
      robots: "noindex, nofollow",
    };
  }

  if (isAdminWorkspacePath(pathname)) {
    return {
      title: "NIRMAQ | Workspace",
      description: "Authorised NIRMAQ workspace.",
      ogImage: SITE_OG_IMAGE,
      ogType: "website",
      robots: "noindex, follow",
    };
  }

  if (mode === "COMING_SOON") {
    return {
      title: "NIRMAQ | Coming Soon",
      description: `${COMING_SOON_HEADLINE} ${COMING_SOON_SUPPORTING_HEADLINE}`,
      ogImage: SITE_OG_IMAGE,
      ogType: "website",
      robots: pathname === "/" ? "index, follow" : "noindex, follow",
    };
  }

  const known = PAGE_META[pathname];
  const meta = known ?? { title: SITE_TITLE, description: SITE_DESCRIPTION };
  return {
    ...meta,
    ogImage: meta.ogImage ?? SITE_OG_IMAGE,
    ogType: meta.ogType ?? "website",
    // Only known public routes are indexable. The login workspace, the
    // design spike, legacy redirect paths and unknown (404) routes are
    // noindex. Ecosystem profile pages are public directory entries.
    robots:
      meta.robots ??
      (known || pathname.startsWith("/ecosystem/")
        ? "index, follow"
        : "noindex, follow"),
  };
}

/** The canonical URL for a route — the one address Google should index for it. */
export function getCanonicalUrl(
  pathname: string,
  mode: SiteMode = "LIVE",
): string {
  if (
    mode === "COMING_SOON" &&
    pathname !== "/" &&
    !isAdminWorkspacePath(pathname)
  ) {
    return "https://nirmaq.in/";
  }
  return `https://nirmaq.in${pathname === "/" ? "/" : pathname}`;
}
