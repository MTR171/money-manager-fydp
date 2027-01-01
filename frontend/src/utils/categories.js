/**
 * Shared Canonical Category Normalization & Metadata Helper (Frontend mirror of backend/ml/category_normalizer.py).
 */

export const CANONICAL_CATEGORIES = [
  'Food/Dining',
  'Tea/Snacks',
  'Entertainment',
  'Housing/Rent',
  'Transport',
  'Utilities',
  'Healthcare',
  'Shopping',
  'Education',
  'Other',
];

export const DEFAULT_CATEGORY_ITEMS = [
  { name: 'Food/Dining',   icon: '🍔', color: '#f59e0b' },
  { name: 'Tea/Snacks',    icon: '☕', color: '#eab308' },
  { name: 'Housing/Rent',  icon: '🏠', color: '#06b6d4' },
  { name: 'Transport',     icon: '🚗', color: '#10b981' },
  { name: 'Entertainment', icon: '🎮', color: '#8b5cf6' },
  { name: 'Utilities',     icon: '⚡', color: '#3b82f6' },
  { name: 'Healthcare',    icon: '💊', color: '#f43f5e' },
  { name: 'Shopping',      icon: '🛍', color: '#f97316' },
  { name: 'Education',     icon: '🎓', color: '#14b8a6' },
  { name: 'Other',         icon: '📦', color: '#84cc16' },
];

export const CATEGORY_COLORS_HEX = {
  'Food/Dining': '#f59e0b',
  'Tea/Snacks': '#eab308',
  'Housing/Rent': '#3b82f6',
  'Transport': '#10b981',
  'Entertainment': '#8b5cf6',
  'Utilities': '#06b6d4',
  'Healthcare': '#f43f5e',
  'Shopping': '#f97316',
  'Education': '#14b8a6',
  'Other': '#84cc16',
  'Savings/Goal Contribution': '#10b981',
};

export const CATEGORY_ALIASES = {
  'Food/Dining': [
    'food/dining', 'meals/canteen', 'meals', 'canteen', 'food', 'dining',
    'lunch', 'dinner', 'breakfast', 'restaurant', 'mess food',
  ],
  'Tea/Snacks': [
    'tea/snacks', 'snacks', 'tea', 'coffee', 'cha', 'tiffin', 'biscuits',
  ],
  'Entertainment': [
    'entertainment', 'hangout', 'adda', 'party', 'movies', 'gaming',
    'gaming/subs', 'fun', 'outing', 'games',
  ],
  'Housing/Rent': [
    'housing/rent', 'rent', 'house rent', 'hostel', 'mess', 'mess/rent',
    'seat rent', 'accommodation', 'housing',
  ],
  'Transport': [
    'transport', 'travel', 'rickshaw', 'bus', 'uber', 'pathao', 'commute',
    'fare', 'transport/travel',
  ],
  'Utilities': [
    'utilities', 'bills', 'wifi', 'internet', 'electricity', 'recharge',
    'mobile', 'utility', 'net/recharge',
  ],
  'Healthcare': [
    'healthcare', 'medical', 'medicine', 'doctor', 'pharmacy', 'health',
  ],
  'Shopping': [
    'shopping', 'clothes', 'gadgets', 'market', 'purchase', 'groceries',
  ],
  'Education': [
    'education', 'edu', 'edu fees', 'edu fee', 'edu fee (separate)',
    'semester', 'semester fee', 'semester/exam fees', 'registration',
    'registration fee', 'registration fees', 'tuition', 'tuition fee',
    'exam fee', 'retake', 'retake fee', 'admission', 'university',
    'books', 'stationery', 'photocopy', 'lab sheet', 'course fee', 'academic',
  ],
};

const ALIAS_LOOKUP = {};
Object.entries(CATEGORY_ALIASES).forEach(([canonical, list]) => {
  ALIAS_LOOKUP[canonical.toLowerCase()] = canonical;
  list.forEach((alias) => {
    ALIAS_LOOKUP[alias.trim().toLowerCase()] = canonical;
  });
});

const EDU_FEE_NOTE_RE =
  /(?:\bregistration\s*fees?\b|\bsemester\s*fees?\b|\bsemester\b|\btuition\s*fees?\b|\btuition\b|\bretake\s*fees?\b|\bretake\b|\bexam\s*fees?\b|\bedu\s*fees?\b|\bcourse\s*fees?\b|\badmission\s*fees?\b|\badmission\b|\bform\s*fill\b|সেমিস্টার|পরীক্ষা|রেজিস্ট্রেশন|রিটেক|শিক্ষা\s*ফি|টিউশন\s*ফি|ভর্তি\s*ফি)/i;

export function normalizeCategory(name = '', note = '') {
  const raw = String(name || '').replace(/\s+/g, ' ').trim();
  const noteStr = String(note || '').replace(/\s+/g, ' ').trim();
  const lower = raw.toLowerCase();

  if (noteStr && (!lower || ['utilities', 'utility', 'bills', 'other'].includes(lower))) {
    if (EDU_FEE_NOTE_RE.test(noteStr)) return 'Education';
  }
  if (!raw) return 'Other';
  if (lower === 'savings/goal contribution') return 'Savings/Goal Contribution';
  return ALIAS_LOOKUP[lower] || raw;
}
