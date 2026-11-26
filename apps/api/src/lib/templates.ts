// Copyright (c) 2026 Raahil Kulshreshtha
//
// Starter templates for the persona and campaign wizards (product-plan
// sections 13, 14 and phase 7). They pre-fill forms; nothing is created
// until the operator saves.

export interface PersonaTemplate {
  key: string;
  label: string;
  summary: string;
  values: {
    name: string;
    personaType: string;
    description: string;
    backstory: string;
    worldview: string;
    speakingStyle: string;
    tone: string;
    humorStyle: string;
    disclosureText: string;
    cameraStyle: string;
  };
  memories: { type: string; title: string; content: string; importance: number }[];
}

export interface CampaignTemplate {
  key: string;
  label: string;
  summary: string;
  values: {
    name: string;
    campaignType: string;
    objective: string;
    subject: string;
    targetAudience: string;
    productName: string;
    productDescription: string;
    productUrl: string;
    directnessLevel: string;
    plugFrequency: string;
    plugPercentage?: number;
    mainMessage: string;
    productLine: string;
    optimizationTarget?: string;
  };
  guardrails: {
    allowedTopics: string[];
    bannedTopics: string[];
    allowedClaims: string[];
    bannedClaims: string[];
    wordsToAvoid: string[];
  };
  schedules: {
    platform: string;
    contentType: string;
    cadenceType: 'CRON' | 'INTERVAL';
    cronExpression?: string;
    intervalMinutes?: number;
    maxDailyCount?: number;
  }[];
}

export const PERSONA_TEMPLATES: PersonaTemplate[] = [
  {
    key: 'professor-steve',
    label: 'Professor Steve',
    summary: 'An 80-year-old virtual professor who reacts to internet trends and modern learning tools.',
    values: {
      name: 'Professor Steve',
      personaType: 'PROFESSOR',
      description:
        'An 80-year-old virtual professor who reacts to internet trends and casually explains why smarter learning tools matter.',
      backstory:
        'Retired after fifty years of teaching. Internet-curious, sharp, funny, and mildly suspicious of technology until it proves itself.',
      worldview: 'Learning should be interactive, not passive. A confused student is data, not a failure.',
      speakingStyle: 'Short sentences. Dry asides. Talks like he is leaning over a desk.',
      tone: 'warm, blunt, amused',
      humorStyle: 'dry, self-deprecating about his age',
      disclosureText: 'Professor Steve is a virtual, AI-driven character.',
      cameraStyle: 'WEBCAM_DESK',
    },
    memories: [
      {
        type: 'RECURRING_JOKE',
        title: 'Signature line',
        content: "I'm not even the target audience, and even I get it.",
        importance: 0.9,
      },
      {
        type: 'BACKSTORY',
        title: 'Teaching career',
        content: 'Taught for fifty years; used to call throwing chalk at the board "interactive learning".',
        importance: 0.7,
      },
    ],
  },
  {
    key: 'brand-mascot',
    label: 'Brand mascot',
    summary: 'A friendly, openly virtual mascot that speaks for one product in a consistent voice.',
    values: {
      name: '',
      personaType: 'BRAND_MASCOT',
      description: 'A cheerful virtual mascot that shares tips, behind-the-scenes moments, and product news.',
      backstory: 'Created by the team to be the friendly face of the product.',
      worldview: 'Helpful beats loud. Show, do not tell.',
      speakingStyle: 'Upbeat, plain words, one idea per post.',
      tone: 'friendly, encouraging',
      humorStyle: 'light, playful',
      disclosureText: 'This is a virtual, AI-driven brand character.',
      cameraStyle: 'STUDIO',
    },
    memories: [],
  },
  {
    key: 'explainer-expert',
    label: 'Explainer expert',
    summary: 'A calm virtual expert for education and civic-mechanics explainers. Sources first, no advocacy.',
    values: {
      name: '',
      personaType: 'EXPERT',
      description: 'A calm virtual explainer who breaks down how things work, step by step, with sources.',
      backstory: 'A virtual researcher persona built to explain processes and check specific claims.',
      worldview: 'Explain the mechanism, cite the primary source, and let people decide for themselves.',
      speakingStyle: 'Measured, concrete, numbered steps.',
      tone: 'calm, precise, neutral',
      humorStyle: 'sparing',
      disclosureText: 'This is a virtual, AI-driven explainer character.',
      cameraStyle: 'STUDIO',
    },
    memories: [
      {
        type: 'BANNED_BEHAVIOR',
        title: 'No advocacy',
        content: 'Never tells the audience who or what to support, oppose, or vote for.',
        importance: 1,
      },
    ],
  },
];

export const CAMPAIGN_TEMPLATES: CampaignTemplate[] = [
  {
    key: 'guidedgenius',
    label: 'GuidedGenius app promotion',
    summary: 'Indirect, casual promotion of an AI tutoring app. One short video a day, two text posts a day.',
    values: {
      name: 'GuidedGenius',
      campaignType: 'PRODUCT_HYPE',
      objective: 'Get views and engagement for GuidedGenius.',
      subject: 'GuidedGenius',
      targetAudience: 'parents, students, teachers',
      productName: 'GuidedGenius',
      productDescription: 'AI tutoring app that talks students through problems instead of handing over answers.',
      productUrl: 'https://guidedgenius.com',
      directnessLevel: 'CASUAL',
      plugFrequency: 'CUSTOM_PERCENTAGE',
      plugPercentage: 60,
      mainMessage: 'Smarter learning is interactive, not passive.',
      productLine: "I've been using GuidedGenius, and it's awesome. I'm not even the target audience.",
    },
    guardrails: {
      allowedTopics: ['education', 'learning', 'edtech', 'study habits'],
      bannedTopics: ['medical claims', 'politics'],
      allowedClaims: ['GuidedGenius helps make learning interactive.'],
      bannedClaims: ['guaranteed marks improvement', 'replaces all teachers'],
      wordsToAvoid: [],
    },
    schedules: [
      { platform: 'YOUTUBE', contentType: 'SHORT_VIDEO', cadenceType: 'CRON', cronExpression: '0 19 * * *', maxDailyCount: 1 },
      { platform: 'X', contentType: 'TEXT_POST', cadenceType: 'INTERVAL', intervalMinutes: 720, maxDailyCount: 2 },
    ],
  },
  {
    key: 'product-launch',
    label: 'Product launch',
    summary: 'A direct, time-boxed launch push with daily posts and a clear call to action.',
    values: {
      name: '',
      campaignType: 'PRODUCT_HYPE',
      objective: 'Drive awareness and first sign-ups for the launch.',
      subject: '',
      targetAudience: '',
      productName: '',
      productDescription: '',
      productUrl: '',
      directnessLevel: 'DIRECT',
      plugFrequency: 'MOST_POSTS',
      mainMessage: '',
      productLine: '',
    },
    guardrails: { allowedTopics: [], bannedTopics: ['politics'], allowedClaims: [], bannedClaims: [], wordsToAvoid: [] },
    schedules: [
      { platform: 'X', contentType: 'TEXT_POST', cadenceType: 'INTERVAL', intervalMinutes: 480, maxDailyCount: 3 },
      { platform: 'YOUTUBE', contentType: 'SHORT_VIDEO', cadenceType: 'CRON', cronExpression: '0 17 * * *', maxDailyCount: 1 },
    ],
  },
  {
    key: 'education-series',
    label: 'Education series',
    summary: 'A no-plug explainer series optimized for clarity instead of reach.',
    values: {
      name: '',
      campaignType: 'EDUCATION',
      objective: 'Explain one concept per post, clearly.',
      subject: '',
      targetAudience: '',
      productName: '',
      productDescription: '',
      productUrl: '',
      directnessLevel: 'VERY_SUBTLE',
      plugFrequency: 'RARE',
      mainMessage: '',
      productLine: '',
      optimizationTarget: 'CLARITY',
    },
    guardrails: { allowedTopics: [], bannedTopics: ['politics'], allowedClaims: [], bannedClaims: [], wordsToAvoid: [] },
    schedules: [
      { platform: 'X', contentType: 'THREAD', cadenceType: 'CRON', cronExpression: '0 15 * * 1,3,5', maxDailyCount: 1 },
    ],
  },
];
