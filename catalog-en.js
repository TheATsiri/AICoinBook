export const CoinbookCatalogEnglish = (() => {
  const collections = new Map([
    ['Ελλάδα · Ευρώ κυκλοφορίας', 'Greece · Circulation euro coins'],
    ['Ιταλία · Ευρώ κυκλοφορίας', 'Italy · Circulation euro coins'],
    ['Γερμανία · Ευρώ κυκλοφορίας', 'Germany · Circulation euro coins'],
    ['Ελληνικά νομίσματα', 'Greek coins'],
    ['Ευρώ αναμνηστικά', 'Euro commemoratives'],
    ['Αρχαία νομίσματα', 'Ancient coins'],
    ['Χωρίς κατηγορία', 'Uncategorized'],
  ]);
  const specifications = [
    ['25,75 χιλ. · 8,50 γρ. · διμεταλλικό, στεφάνη χαλκονικελίου.', '25.75 mm · 8.50 g · bimetallic with a copper-nickel outer ring.'],
    ['23,25 χιλ. · 7,50 γρ. · διμεταλλικό, στεφάνη ορείχαλκου νικελίου.', '23.25 mm · 7.50 g · bimetallic with a nickel-brass outer ring.'],
    ['24,25 χιλ. · 7,80 γρ. · κράμα Nordic Gold, οδοντωτή περιφέρεια.', '24.25 mm · 7.80 g · Nordic Gold alloy with a finely scalloped edge.'],
    ['22,25 χιλ. · 5,74 γρ. · κράμα Nordic Gold, σχήμα ισπανικού άνθους.', '22.25 mm · 5.74 g · Nordic Gold alloy with a Spanish flower shape.'],
  ];
  const referenceNote = [
    'Κοινή όψη πρώτης σειράς, σχέδιο Luc Luycx. Εικόνες αναφοράς: ΕΚΤ και Ευρωπαϊκή Επιτροπή. Η κατάσταση είναι ενδεικτική· δεν έχει εξεταστεί φυσικό νόμισμα.',
    'First-series common side, designed by Luc Luycx. Reference images from the European Central Bank and the European Commission. The condition is indicative. The physical coin has not been graded.',
  ];
  const nationalDesigns = {
    gr: [
      ['Η Ευρώπη πάνω στον Δία, μεταμορφωμένο σε ταύρο, από ψηφιδωτό της Σπάρτης του 3ου αιώνα. Σχεδιαστής Γιώργος Σταματόπουλος. Περιφέρεια «ΕΛΛΗΝΙΚΗ ΔΗΜΟΚΡΑΤΙΑ».', 'Europa rides Zeus in the form of a bull, based on a third-century mosaic from Sparta. Designed by Giorgos Stamatopoulos. Edge inscription: “HELLENIC REPUBLIC” in Greek.'],
      ['Η γλαύκα από αθηναϊκό τετράδραχμο του 5ου αιώνα π.Χ. Σχεδιαστής Γιώργος Σταματόπουλος.', 'The owl is based on a fifth-century BC Athenian tetradrachm. Designed by Giorgos Stamatopoulos.'],
      ['Πορτρέτο του Ελευθερίου Βενιζέλου (1864–1936). Σχεδιαστής Γιώργος Σταματόπουλος.', 'Portrait of Eleftherios Venizelos (1864–1936). Designed by Giorgos Stamatopoulos.'],
      ['Πορτρέτο του Ιωάννη Καποδίστρια (1776–1831), πρώτου Κυβερνήτη της Ελλάδας. Σχεδιαστής Γιώργος Σταματόπουλος.', 'Portrait of Ioannis Kapodistrias (1776–1831), the first Governor of Greece. Designed by Giorgos Stamatopoulos.'],
    ],
    it: [
      ['Πορτρέτο του Δάντη από έργο του Ραφαήλ στο Βατικανό. Σήμα R (Ρώμη). Περιφέρεια «2*» έξι φορές με εναλλασσόμενο προσανατολισμό.', 'Portrait of Dante from a work by Raphael in the Vatican. Mint mark R (Rome). The edge inscription “2*” appears six times, alternating upright and inverted.'],
      ['Το σχέδιο του Λεονάρντο ντα Βίντσι για τις ιδανικές αναλογίες του ανθρώπινου σώματος. Σήμα R (Ρώμη).', 'Leonardo da Vinci’s drawing of the ideal proportions of the human body. Mint mark R (Rome).'],
      ['Το έφιππο άγαλμα του Μάρκου Αυρηλίου στην Πλατεία του Καπιτωλίου στη Ρώμη. Σήμα R (Ρώμη).', 'The equestrian statue of Marcus Aurelius on Rome’s Capitoline Hill. Mint mark R (Rome).'],
      ['Το φουτουριστικό γλυπτό «Μοναδικές μορφές συνέχειας στον χώρο» του Ουμπέρτο Μποτσιόνι. Σήμα R (Ρώμη).', 'Umberto Boccioni’s Futurist sculpture “Unique Forms of Continuity in Space”. Mint mark R (Rome).'],
    ],
    de: [
      ['Ο ομοσπονδιακός αετός, έμβλημα της Γερμανίας. Περιφέρεια «EINIGKEIT UND RECHT UND FREIHEIT».', 'The federal eagle, Germany’s national emblem. Edge inscription: “EINIGKEIT UND RECHT UND FREIHEIT” (Unity and Justice and Freedom).'],
      ['Ο ομοσπονδιακός αετός πλαισιωμένος από τα δώδεκα αστέρια της Ευρώπης.', 'The federal eagle surrounded by the twelve stars of Europe.'],
      ['Η Πύλη του Βρανδεμβούργου, σύμβολο της διαίρεσης και της επανένωσης της Γερμανίας. Σήμα G (Καρλσρούη).', 'The Brandenburg Gate, a symbol of Germany’s division and reunification. Mint mark G (Karlsruhe).'],
      ['Η Πύλη του Βρανδεμβούργου στο Βερολίνο. Σήμα D (Μόναχο).', 'The Brandenburg Gate in Berlin. Mint mark D (Munich).'],
    ],
  };
  const descriptions = new Map();
  const countries = new Map([['Ελλάδα', 'Greece'], ['Ιταλία', 'Italy'], ['Γερμανία', 'Germany']]);
  const titles = new Map([
    ['Η Ευρώπη και ο Δίας', 'Europa and Zeus'],
    ['Η αθηναϊκή γλαύκα', 'The Athenian owl'],
    ['Ελευθέριος Βενιζέλος', 'Eleftherios Venizelos'],
    ['Ιωάννης Καποδίστριας', 'Ioannis Kapodistrias'],
    ['Δάντης Αλιγκιέρι', 'Dante Alighieri'],
    ['Ο Άνθρωπος του Βιτρούβιου', 'The Vitruvian Man'],
    ['Μάρκος Αυρήλιος', 'Marcus Aurelius'],
    ['Ουμπέρτο Μποτσιόνι', 'Umberto Boccioni'],
    ['Ο ομοσπονδιακός αετός', 'The federal eagle'],
    ['Η Πύλη του Βρανδεμβούργου', 'The Brandenburg Gate'],
  ]);
  function denomination(value) {
    const cents = /^(\d+)\s+(?:λεπτά|λεπτό)$/iu.exec(value);
    if (cents) return `${cents[1]} ${cents[1] === '1' ? 'cent' : 'cents'}`;
    const euros = /^(\d+(?:[,.]\d+)?)\s*€$/u.exec(value);
    return euros ? `€${euros[1].replace(',', '.')}` : value;
  }
  function name(value) {
    if (titles.has(value)) return titles.get(value);
    const [amount, title, ...remaining] = value.split(' · ');
    if (!title || remaining.length || !titles.has(title)) return value;
    return `${denomination(amount)} · ${titles.get(title)}`;
  }
  for (const [country, designs] of Object.entries(nationalDesigns)) {
    const source = `https://www.ecb.europa.eu/euro/coins/html/${country}.en.html`;
    designs.forEach(([greek, english], index) => {
      const [greekSpecs, englishSpecs] = specifications[index];
      descriptions.set(
        `${greek} ${greekSpecs} ${referenceNote[0]} ${source}`,
        `${english} ${englishSpecs} ${referenceNote[1]} ${source}`,
      );
    });
  }
  return {
    collection: value => collections.get(value) ?? value,
    description: value => descriptions.get(value) ?? value,
    country: value => countries.get(value) ?? value,
    denomination,
    name,
  };
})();
