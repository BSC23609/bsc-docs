// Document categories (shown as filters and in the upload form)
const CATEGORIES = [
  'Vehicle Insurance',
  'Vehicle Documents (RC / FC / Permit / PUC / Tax)',
  'Other Insurance',
  'Licences & Registrations',
  'Certificates & Approvals',
  'Statutory Compliance',
  'Agreements & Contracts',
  'AMC & Service Contracts',
  'Bank & Financial',
  'Policies & Manuals',
  'Other',
];

// Keyword rules used when no category is chosen (and as a backup when AI says "Other").
// Order matters: the first matching rule wins.
const RULES = [
  ['Vehicle Insurance', /(insurance|policy|insur)[\s\S]*(vehicle|motor|lorry|truck|trailer|tanker|goods\s*carr|car\b|bike|two\s*wheeler|\bTN\s?\d{2})|(vehicle|motor|lorry|truck|goods\s*carr|\bTN\s?\d{2})[\s\S]*(insurance|policy)/i],
  ['Vehicle Documents (RC / FC / Permit / PUC / Tax)', /\b(rc|fc|puc)\b|registration certificate|fitness|permit|pollution|road\s*tax|green\s*tax|vehicle\s*tax|\bTN\s?\d{2}\s?[A-Z]{1,2}\s?\d{3,4}\b/i],
  ['AMC & Service Contracts', /\bamc\b|annual\s*maintenance|service\s*contract|warranty/i],
  ['Bank & Financial', /\bbank\b|guarantee|\bbg\b|letter\s*of\s*credit|\blc\b|loan|sanction|fixed\s*deposit|\bfd\b|audit|balance\s*sheet|financial|cma/i],
  ['Agreements & Contracts', /agreement|contract|\blease\b|rental|\bmou\b|\bdeed\b|tie[-\s]?up/i],
  ['Policies & Manuals', /manual|handbook|\bsop\b|procedure|hr\s*policy|company\s*policy|code\s*of\s*conduct/i],
  ['Other Insurance', /insurance|insur|mediclaim|\bgpa\b|\bgmc\b|workmen|\bwc\b\s*policy|fire\s*policy|marine|burglary/i],
  ['Certificates & Approvals', /\biso\b|certificat|approval|\bbis\b|calibration|\bmtc\b|test\s*report/i],
  ['Licences & Registrations', /licen[cs]e|registration|\bnoc\b|consent|\bcto\b|\bcte\b|\bgst\b|\bpan\b|udyam|\bmsme\b|\biec\b|trade\s*licen/i],
  ['Statutory Compliance', /\bpf\b|\besi\b|\bepf\b|labour|return|compliance|\bform\s*\d|professional\s*tax|\btds\b|factory\s*act|pollution\s*control/i],
];

function guessCategory(...texts) {
  const t = texts.filter(Boolean).join(' ');
  if (!t.trim()) return 'Other';
  for (const [cat, re] of RULES) if (re.test(t)) return cat;
  return 'Other';
}

module.exports = { CATEGORIES, guessCategory };
