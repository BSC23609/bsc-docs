// Seed content for the Company Profile page. Admins edit it in the app (Profile → Edit);
// this is only written on first boot when no profile exists yet.
const DEFAULT_PROFILE = {
  name: 'Bharat Steel (Chennai) Pvt. Ltd.',
  tagline: 'Steel stockist and processing centre since 1989',
  intro: [
    'Bharat Steel (Chennai) Pvt. Ltd. (BSC) is a Chennai-based steel stockist and processing centre. What started in 1989 with four people has grown into the flagship of The Bharat Steel Group, a family of 200+ people.',
    'BSC operates as both stockist and processing mill: we hold ready stock of structural steel, plates and sheets, and process coils into cut-to-length sheets, slit coils and ready-to-use steel at our Chennai and Salem facilities.',
  ],
  facts: [
    { label: 'Founded', value: '1989, Chennai' },
    { label: 'Incorporated', value: '2004 as Bharat Steel (Chennai) Pvt. Ltd.' },
    { label: 'Processing unit', value: 'G2 Steel Services, Salem (2007)' },
    { label: 'Enterprise class', value: 'Medium enterprise (MSMED Act)' },
    { label: 'Group strength', value: '200+ people' },
    { label: 'ERP', value: 'SAP Business One' },
  ],
  sections: [
    {
      title: 'What we do',
      items: [
        'Stocking and trading of structural steel, HR plates, sheets and coils',
        'Slitting and cut-to-length processing (G2 Steel Services, Salem)',
        'Ready-to-use steel: base plates, flanges, webs and flats cut to drawing',
        'Supply of high-strength and structural grades for fabrication and PEB',
      ],
    },
    {
      title: 'Product range',
      items: [
        'HR Plate E250 / E350: 5 mm to 25 mm, widths 1250 / 1500 / 2000, length 6300',
        'Chequered plate: 3 mm to 8 mm, 1250 wide, 2500 / 6300 lengths',
        'HR Sheet E250: 2, 3 and 4 mm in 1250 x 2500',
        'NPB parallel flange beams: 200 x 100 to 600 x 220 (E250)',
        'ISMB / RS joists: 150 x 75 to 300 x 140',
        'MS channels: 75 x 40 to 400 x 100',
        'MS angles: 50 x 50 x 6 to 150 x 150 x 20',
      ],
    },
    {
      title: 'Grades',
      items: ['E250', 'E350', 'E450', 'E550', 'High-strength steels'],
    },
    {
      title: 'Sourcing and authorisations',
      items: [
        'SAIL authorised distributor',
        'JSW Steel authorised distributor',
        'Direct supplies from RINL, JSW Steel and Tata Steel',
      ],
    },
  ],
  milestones: [
    { year: '1989', text: 'Bharat Steel founded in Chennai with four people' },
    { year: '2004', text: 'Incorporated as Bharat Steel (Chennai) Pvt. Ltd.' },
    { year: '2007', text: 'G2 Steel Services, Salem set up for slitting and cut-to-length' },
    { year: '2017', text: 'Crayon Roofings & Structures joins the group' },
    { year: '2022', text: 'Metfraa Steel Buildings joins the group' },
  ],
  offices: [
    {
      name: 'Registered Office',
      address: 'No.147, Survey No. 133, Thirunilai Village, Ponneri Taluk, Chennai - 600103',
      phone: '044 6791 7800',
      email: 'info@bharatsteels.in',
    },
    {
      name: 'Branch Office, Coimbatore',
      address: 'Indian Bank Building, 16, Senthil Kumar Nagar, Vilankurichi Main Road, Cheranmanagar, Coimbatore - 641035',
      phone: '94440 85016',
      email: 'info@bharatsteels.in',
    },
  ],
  website: 'https://bharatsteels.in',
};

const CATEGORIES = [
  'Company Profile',
  'Brochures & Catalogues',
  'Certificates & Approvals',
  'Statutory & Registration',
  'Policies & Manuals',
  'Presentations',
  'Agreements & Contracts',
  'Financials',
  'Other',
];

module.exports = { DEFAULT_PROFILE, CATEGORIES };
