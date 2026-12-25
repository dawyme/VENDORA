// Builds the reviewed, static Phase 5 theme manifests. Run with:
// node scripts/build-theme-catalog.mjs
// The generated catalog is source, not a runtime download or an executable upload.
import { writeFileSync } from 'node:fs';

const categoryPresets = {
  fashion: {
    store: 'Atelier North', headline: 'Considered pieces, made to last.',
    description: 'A wardrobe edit for everyday rituals and enduring style.',
    products: [
      ['linen-shirt', 'The Linen Shirt', 'Relaxed tailoring in breathable linen.', 8900, 'shirt'],
      ['wool-coat', 'North Wool Coat', 'A softly structured coat for colder days.', 18900, 'coat'],
      ['pleated-trouser', 'Pleated Trouser', 'An easy silhouette with a precise finish.', 11900, 'trouser'],
      ['silk-scarf', 'Silk Scarf', 'A small, vivid finishing detail.', 4900, 'scarf'],
    ],
  },
  shoes: {
    store: 'Sole & Street', headline: 'Move with intention.',
    description: 'Sneakers, sandals and daily essentials for every pace.',
    products: [
      ['court-low', 'Court Low', 'A clean court silhouette with everyday cushioning.', 9800, 'shoe'],
      ['trail-runner', 'Trail Runner', 'Grip and comfort for the path less travelled.', 13900, 'runner'],
      ['canvas-sneaker', 'Canvas Sneaker', 'An understated staple, made to go anywhere.', 6500, 'sneaker'],
      ['leather-sandal', 'Leather Sandal', 'Simple straps and a supple finish.', 8900, 'sandal'],
    ],
  },
  electronics: {
    store: 'Circuit House', headline: 'Technology, thoughtfully connected.',
    description: 'Useful technology for work, play and everything between.',
    products: [
      ['studio-headphones', 'Studio Headphones', 'Immersive sound with all-day comfort.', 19900, 'headphones'],
      ['pocket-camera', 'Pocket Camera', 'A compact companion for everyday moments.', 12900, 'camera'],
      ['mini-speaker', 'Mini Speaker', 'Room-filling sound in a small footprint.', 7900, 'speaker'],
      ['smart-display', 'Smart Display', 'A calm home for your daily dashboard.', 15900, 'display'],
    ],
  },
  beauty: {
    store: 'Maison Glow', headline: 'Your ritual, beautifully considered.',
    description: 'Thoughtful formulas and small moments of self-care.',
    products: [
      ['rose-serum', 'Rose Serum', 'A lightweight daily facial serum.', 5800, 'serum'],
      ['velvet-lipstick', 'Velvet Lipstick', 'Soft colour with a comfortable finish.', 3200, 'lipstick'],
      ['botanical-cream', 'Botanical Cream', 'A rich moisturiser with plant extracts.', 4600, 'cream'],
      ['glow-oil', 'Glow Oil', 'A few drops for a luminous finish.', 6200, 'oil'],
    ],
  },
  health: {
    store: 'Vital Daily', headline: 'Small habits. Meaningful energy.',
    description: 'Everyday wellness, movement and nourishing essentials.',
    products: [
      ['daily-vitamin', 'Daily Vitamin', 'A simple daily nutritional companion.', 2400, 'bottle'],
      ['yoga-mat', 'Yoga Mat', 'Supportive cushioning for your practice.', 7200, 'mat'],
      ['herbal-tea', 'Herbal Tea', 'A calming blend for a quieter moment.', 1800, 'tea'],
      ['resistance-band', 'Resistance Band', 'Versatile resistance for any routine.', 2900, 'band'],
    ],
  },
  furniture: {
    store: 'Hearth & Form', headline: 'A home with a point of view.',
    description: 'Furniture and objects that make a space feel considered.',
    products: [
      ['lounge-chair', 'Lounge Chair', 'A generous chair for slow afternoons.', 24900, 'chair'],
      ['oak-table', 'Oak Table', 'Warm timber and a clean, useful form.', 32900, 'table'],
      ['linen-sofa', 'Linen Sofa', 'An inviting seat in a soft natural weave.', 54900, 'sofa'],
      ['ceramic-vase', 'Ceramic Vase', 'A quiet sculptural accent.', 3900, 'vase'],
    ],
  },
  grocery: {
    store: 'Good Aisle', headline: 'Good food, close to home.',
    description: 'Fresh produce, pantry staples and neighbourhood favourites.',
    products: [
      ['seasonal-produce', 'Seasonal Produce', 'A colourful box of just-picked favourites.', 1800, 'produce'],
      ['sourdough', 'Sourdough Loaf', 'Slow-fermented and baked for sharing.', 650, 'bread'],
      ['olive-oil', 'Olive Oil', 'A pantry essential with a peppery finish.', 1400, 'oil'],
      ['fresh-flowers', 'Fresh Flowers', 'A little seasonal colour for the table.', 1200, 'flowers'],
    ],
  },
  food: {
    store: 'The Long Table', headline: 'Come hungry. Leave inspired.',
    description: 'Seasonal cooking, shared plates and a seat at the table.',
    products: [
      ['seasonal-plate', 'Seasonal Plate', 'A rotating plate built around the market.', 1800, 'plate'],
      ['spice-bowl', 'Spice Bowl', 'Warm aromatics and a little adventure.', 1400, 'bowl'],
      ['baker-box', 'Baker’s Box', 'A selection of fresh bakes to share.', 2200, 'bread'],
      ['house-cocktail', 'House Cocktail', 'A botanical drink made for the table.', 1600, 'drink'],
    ],
  },
  automotive: {
    store: 'Torque Works', headline: 'Keep every journey moving.',
    description: 'Dependable parts and workshop essentials for the road ahead.',
    products: [
      ['brake-set', 'Performance Brake Set', 'Confident stopping for everyday driving.', 12900, 'brake'],
      ['all-weather-tyre', 'All-Weather Tyre', 'Prepared for changing road conditions.', 9800, 'tyre'],
      ['workshop-kit', 'Workshop Kit', 'The tools you reach for most.', 6900, 'tools'],
      ['oil-filter', 'Oil Filter', 'A precise replacement for routine care.', 1900, 'filter'],
    ],
  },
  climate: {
    store: 'Climate Works', headline: 'Comfort, precisely controlled.',
    description: 'Cooling, heating and repair support for a comfortable space.',
    products: [
      ['split-unit', 'Quiet Split Unit', 'Efficient comfort with a discreet footprint.', 34900, 'ac'],
      ['air-filter', 'Air Filter Set', 'Cleaner airflow for your system.', 2900, 'filter'],
      ['thermostat', 'Smart Thermostat', 'A simpler way to manage the climate.', 12900, 'thermostat'],
      ['service-kit', 'Service Kit', 'Essentials for routine maintenance.', 4900, 'tools'],
    ],
  },
  jewelry: {
    store: 'Gilded House', headline: 'Keep a little light close.',
    description: 'Finishing touches, heirloom gestures and modern keepsakes.',
    products: [
      ['gold-hoops', 'Gold Hoops', 'A classic pair with an easy shine.', 7900, 'jewelry'],
      ['pearl-pendant', 'Pearl Pendant', 'A quiet luminescent focal point.', 9900, 'pendant'],
      ['signet-ring', 'Signet Ring', 'A personal mark, made to be worn.', 6900, 'ring'],
      ['chain-bracelet', 'Chain Bracelet', 'A fine link with everyday versatility.', 5400, 'bracelet'],
    ],
  },
  watches: {
    store: 'Time & Form', headline: 'Time, well kept.',
    description: 'Considered timepieces for every wrist and every pace.',
    products: [
      ['field-watch', 'Field Watch', 'A sturdy dial for days in motion.', 15900, 'watch'],
      ['chrono-watch', 'Chrono Watch', 'Precision with a sporty spirit.', 21900, 'chrono'],
      ['slim-watch', 'Slim Watch', 'An understated essential.', 11900, 'watch'],
      ['leather-strap', 'Leather Strap', 'A considered upgrade for your timepiece.', 3900, 'strap'],
    ],
  },
  sports: {
    store: 'Move Club', headline: 'Make room for movement.',
    description: 'Equipment and everyday essentials for active days.',
    products: [
      ['training-dumbbell', 'Training Dumbbell', 'A dependable weight for your next session.', 4900, 'dumbbell'],
      ['running-bottle', 'Running Bottle', 'Hydration that keeps up.', 2200, 'bottle'],
      ['court-ball', 'Court Ball', 'Built for bright courts and fast games.', 3200, 'ball'],
      ['yoga-block', 'Yoga Block', 'A steady foundation for your practice.', 2800, 'block'],
    ],
  },
  baby: {
    store: 'Little Lark', headline: 'Little things, big wonder.',
    description: 'Gentle essentials and keepsakes for your smallest people.',
    products: [
      ['cotton-onesie', 'Cotton Onesie', 'Soft, easy layers for little ones.', 2400, 'onesie'],
      ['wood-rattle', 'Wood Rattle', 'A gentle sound for curious hands.', 1900, 'rattle'],
      ['muslin-blanket', 'Muslin Blanket', 'A breathable layer for naps and strolls.', 3200, 'blanket'],
      ['growth-book', 'Growth Book', 'A keepsake for the first chapters.', 1600, 'book'],
    ],
  },
  toys: {
    store: 'Playbox', headline: 'Make something wonderful.',
    description: 'Playful objects for big imaginations and shared adventures.',
    products: [
      ['building-bricks', 'Building Bricks', 'Endless possibilities, one piece at a time.', 3900, 'bricks'],
      ['puzzle-adventure', 'Puzzle Adventure', 'A picture worth putting together.', 2400, 'puzzle'],
      ['race-car', 'Race Car', 'Ready for the next imaginary grand prix.', 2800, 'car'],
      ['art-set', 'Art Set', 'A bright box of possibilities.', 3200, 'art'],
    ],
  },
  books: {
    store: 'Chapter & Quill', headline: 'Find your next great read.',
    description: 'Books, paper goods and tools for a well-used desk.',
    products: [
      ['novel-edition', 'The Night Garden', 'A new novel for slow evenings.', 1800, 'book'],
      ['notebook', 'Field Notebook', 'A lay-flat home for your next idea.', 1200, 'notebook'],
      ['fountain-pen', 'Fountain Pen', 'A considered tool for careful words.', 4900, 'pen'],
      ['poetry-collection', 'Small Poems', 'A collection to return to.', 1400, 'book'],
    ],
  },
  art: {
    store: 'Maker Commons', headline: 'Made by hand, kept with care.',
    description: 'Original objects, small batches and the hands behind them.',
    products: [
      ['clay-bowl', 'Clay Bowl', 'Hand-thrown and finished in a soft glaze.', 4200, 'bowl'],
      ['woven-throw', 'Woven Throw', 'A tactile layer with an artisan finish.', 7800, 'throw'],
      ['print-edition', 'Print Edition', 'A small-run print for your wall.', 3600, 'print'],
      ['ceramic-cup', 'Ceramic Cup', 'A everyday ritual, made by hand.', 2800, 'cup'],
    ],
  },
  digital: {
    store: 'Create Supply', headline: 'Make something of your own.',
    description: 'Thoughtful templates, assets and tools for independent creators.',
    products: [
      ['portfolio-template', 'Portfolio Template', 'A polished home for your best work.', 4900, 'template'],
      ['icon-pack', 'Essential Icon Pack', 'A consistent set of interface symbols.', 1900, 'icons'],
      ['social-kit', 'Social Kit', 'Templates for a coherent launch.', 3200, 'social'],
      ['font-license', 'Type License', 'A useful licence for your next project.', 2400, 'type'],
    ],
  },
  pet: {
    store: 'Paw & Pantry', headline: 'Happy tails start here.',
    description: 'Nourishment, care and playful essentials for your companion.',
    products: [
      ['pet-food', 'Daily Pet Food', 'A balanced everyday recipe.', 3200, 'pet-food'],
      ['lead-collar', 'Everyday Lead', 'A comfortable walk, made together.', 2800, 'lead'],
      ['chew-toy', 'Chew Toy', 'A durable outlet for play.', 1400, 'toy'],
      ['pet-bed', 'Cozy Pet Bed', 'A soft place to land.', 5900, 'bed'],
    ],
  },
  general: {
    store: 'Everywhere Market', headline: 'Find something for every day.',
    description: 'A considered mix of useful, beautiful and unexpected things.',
    products: [
      ['everyday-mug', 'Everyday Mug', 'A dependable companion for your morning.', 1800, 'mug'],
      ['desk-lamp', 'Desk Lamp', 'A warm pool of light for focused work.', 6900, 'lamp'],
      ['canvas-bag', 'Canvas Bag', 'An easy carry for daily errands.', 3200, 'bag'],
      ['home-candle', 'Home Candle', 'A quiet scent for a slower evening.', 2400, 'candle'],
    ],
  },
};

const families = {
  editorial: ['hero', 'featured-products', 'categories', 'story', 'newsletter'],
  bold: ['hero', 'featured-products', 'categories', 'newsletter'],
  minimal: ['hero', 'featured-products', 'story'],
  marketplace: ['hero', 'categories', 'featured-products', 'newsletter'],
  gallery: ['hero', 'featured-products', 'categories', 'story'],
  dashboard: ['hero', 'categories', 'featured-products', 'newsletter'],
  dark: ['hero', 'featured-products', 'story', 'newsletter'],
  playful: ['hero', 'categories', 'featured-products', 'newsletter'],
  clinical: ['hero', 'featured-products', 'categories', 'story'],
  retro: ['hero', 'featured-products', 'categories', 'newsletter'],
  magazine: ['hero', 'featured-products', 'categories', 'story', 'newsletter'],
  service: ['hero', 'categories', 'featured-products', 'story'],
};

// Each row is a deliberate design decision: identity, structure, navigation,
// product presentation, detail presentation, palette, typography and artwork.
const rows = [
  ['couture-atelier','Couture Atelier','fashion','Editorial luxury','editorial','editorial-split','classic','split','masonry','editorial',['#5b1f2d','#d7b56d','#f8f3ec','#fffaf5','#281d22','#806b70'],['serif','sans'],'fashion'],
  ['street-form','Street Form','fashion','Urban statement','bold','bold-mosaic','split','overlay','tiles','bold',['#111111','#d8ff3e','#f2f2ed','#ffffff','#111111','#5e5e58'],['display','sans'],'fashion'],
  ['linen-edit','Linen Edit','fashion','Soft magazine','magazine','magazine-columns','centered','center','list','editorial',['#667356','#d9c7a7','#f5f1e8','#fffdf8','#303b2d','#8a8d7d'],['serif','sans'],'fashion'],
  ['noir-wardrobe','Noir Wardrobe','fashion','After-dark luxury','dark','dark-editorial','minimal','full','rail','luxury',['#17171b','#c5a46d','#111114','#1d1d22','#f5f0e8','#aaa19a'],['display','sans'],'fashion'],
  ['denim-diary','Denim Diary','fashion','Casual scrapbook','playful','scrapbook-grid','classic','stack','masonry','casual',['#31567a','#e7a85c','#f4f0e7','#fffdf8','#263b50','#7b8790'],['rounded','sans'],'fashion'],
  ['sole-supply','Sole Supply','shoes','Sneaker drop','bold','product-drop','utility','overlay','tiles','bold',['#171717','#ff5c35','#f4f4ef','#ffffff','#171717','#6c6c67'],['display','sans'],'shoe'],
  ['stride-studio','Stride Studio','shoes','Athletic kinetic','dashboard','kinetic-split','split','split','list','sport',['#164e63','#a3e635','#eef7f5','#ffffff','#14313b','#64777b'],['sans','sans'],'runner'],
  ['court-classic','Court Classic','shoes','Retro court','retro','retro-grid','centered','center','grid','casual',['#244b38','#e8b44f','#f4ead7','#fffaf0','#263b2e','#8b806d'],['serif','sans'],'sneaker'],
  ['barefoot-edit','Barefoot Edit','shoes','Natural minimal','minimal','minimal-gallery','minimal','center','rail','minimal',['#8a6f52','#d9c8a8','#f7f4ed','#fffefa','#3e382f','#918a7d'],['serif','sans'],'sandal'],
  ['circuit-retail','Circuit Retail','electronics','Technical retail','dashboard','technical-dashboard','utility','split','list','technical',['#173f5f','#20c997','#edf5f7','#ffffff','#172b3a','#6c8290'],['mono','sans'],'headphones'],
  ['volt-market','Volt Market','electronics','Neon marketplace','bold','neon-grid','split','overlay','tiles','bold',['#18152e','#b6ff00','#211b3b','#2b2350','#f7f4ff','#b0a5cc'],['display','sans'],'speaker'],
  ['silicon-supply','Silicon Supply','electronics','Modular clarity','minimal','modular-catalog','centered','center','grid','minimal',['#334155','#7dd3fc','#f1f5f9','#ffffff','#1e293b','#718096'],['sans','sans'],'display'],
  ['orbit-tech','Orbit Tech','electronics','Future orbital','gallery','orbital-hero','minimal','full','rail','luxury',['#0f172a','#67e8f9','#080d1c','#111a30','#ecfeff','#8ca3b8'],['display','sans'],'camera'],
  ['velvet-glow','Velvet Glow','beauty','Velvet editorial','editorial','beauty-editorial','classic','split','masonry','luxury',['#6d2846','#e7a6b7','#fbf1f3','#fff9fb','#3c2030','#967487'],['serif','sans'],'lipstick'],
  ['botanical-beauty','Botanical Beauty','beauty','Apothecary natural','magazine','apothecary-story','centered','center','list','editorial',['#496b4b','#d8c99b','#f2f4e9','#fffef7','#2f402e','#7e8b72'],['serif','sans'],'cream'],
  ['glow-lab','Glow Lab','beauty','Clinical modern','clinical','clinical-card','utility','split','grid','technical',['#356859','#8de0c2','#eef8f4','#ffffff','#203d35','#74918a'],['sans','sans'],'serum'],
  ['rose-ritual','Rose Ritual','beauty','Romantic edition','editorial','soft-editorial','centered','center','masonry','editorial',['#a34f68','#f0c5c9','#fff5f4','#fffdfb','#51303a','#a98588'],['serif','sans'],'oil'],
  ['vitality-daily','Vitality Daily','health','Wellness tiles','playful','wellness-tiles','classic','stack','tiles','casual',['#3c7a57','#d9ed92','#f2f7e9','#ffffff','#294c38','#7d9179'],['rounded','sans'],'bottle'],
  ['calm-clinic','Calm Clinic','health','Clinical calm','clinical','calm-sidebar','utility','split','list','technical',['#416b78','#b9d9df','#f1f7f8','#ffffff','#293f49','#7c9299'],['sans','sans'],'mat'],
  ['movement-nourish','Movement & Nourish','health','Energetic routine','bold','energetic-hero','split','overlay','tiles','sport',['#d04b2b','#f4d35e','#fff7e8','#ffffff','#3b2924','#927b6c'],['display','sans'],'band'],
  ['herbal-rhythm','Herbal Rhythm','health','Botanical story','magazine','botanical-story','centered','center','list','editorial',['#55734f','#c4d6a4','#f4f5e9','#fffef8','#33452f','#879079'],['serif','sans'],'tea'],
  ['hearth-form','Hearth & Form','furniture','Warm home editorial','editorial','home-editorial','classic','split','masonry','editorial',['#6b4936','#d6a86c','#f5efe5','#fffaf2','#3d3028','#8d7b6b'],['serif','sans'],'chair'],
  ['nordic-nest','Nordic Nest','furniture','Scandinavian minimal','minimal','scandi-grid','minimal','center','grid','minimal',['#536b70','#d8c7b2','#f3f3ee','#fffefa','#35464a','#899493'],['sans','sans'],'sofa'],
  ['industrial-interior','Industrial Interior','furniture','Loft utility','dashboard','loft-grid','utility','split','list','technical',['#4b4540','#c47b4a','#ece8e1','#faf8f3','#302d2a','#8c8279'],['mono','sans'],'table'],
  ['studio-home','Studio Home','furniture','Gallery home','gallery','gallery-home','centered','full','rail','gallery',['#5e5750','#d5b899','#eee9e1','#fffdf8','#39332f','#918780'],['serif','sans'],'vase'],
  ['market-basket','Market Basket','grocery','Neighbourhood marketplace','marketplace','marketplace','classic','split','tiles','casual',['#39734d','#f2c14e','#f3f7ed','#ffffff','#29432f','#7e927c'],['rounded','sans'],'produce'],
  ['fresh-counter','Fresh Counter','grocery','Produce market','playful','produce-grid','split','stack','masonry','casual',['#d05b35','#8bc34a','#fff4df','#fffef8','#4b3b29','#9b8c72'],['rounded','sans'],'bread'],
  ['pantry-piece','Pantry Piece','grocery','Pantry editorial','magazine','pantry-editorial','centered','center','list','editorial',['#765536','#d6b56d','#f6f0e4','#fffdf7','#3f3328','#928372'],['serif','sans'],'oil'],
  ['local-aisle','Local Aisle','grocery','Community market','marketplace','community-market','utility','split','tiles','casual',['#2f6f73','#e9a23b','#eef6f3','#ffffff','#28484b','#7d9693'],['sans','sans'],'flowers'],
  ['table-story','Table Story','food','Restaurant editorial','editorial','restaurant-split','classic','split','masonry','editorial',['#6e2f2a','#d9a441','#f8efe2','#fffaf2','#3b2422','#947b70'],['serif','sans'],'plate'],
  ['spice-route','Spice Route','food','Vibrant market','bold','spice-mosaic','split','overlay','tiles','bold',['#a43b27','#f2b134','#fff3df','#fffaf0','#4a2920','#9b7661'],['display','sans'],'bowl'],
  ['bakery-noir','Bakery Noir','food','After-hours bakery','dark','dark-bakery','minimal','full','rail','luxury',['#211a18','#d6a35f','#171210','#251c18','#f8e9d2','#ae9580'],['serif','sans'],'bread'],
  ['weeknight-kitchen','Weeknight Kitchen','food','Everyday kitchen','playful','kitchen-cards','classic','stack','tiles','casual',['#3e7257','#ef8354','#f4f6e9','#ffffff','#2e4937','#89977e'],['rounded','sans'],'drink'],
  ['torque-works','Torque Works','automotive','Industrial workshop','service','workshop','utility','split','list','technical',['#343a40','#f28c28','#eceff1','#ffffff','#20262b','#7f8991'],['mono','sans'],'brake'],
  ['apex-parts','Apex Parts','automotive','Performance bold','bold','performance','split','overlay','tiles','sport',['#111827','#ef4444','#f3f4f6','#ffffff','#111827','#6b7280'],['display','sans'],'tyre'],
  ['garage-essentials','Garage Essentials','automotive','Practical service','service','service-panel','utility','split','list','technical',['#4a5d23','#e0a458','#f3f4ed','#ffffff','#303b25','#849078'],['sans','sans'],'tools'],
  ['climate-control','Climate Control','climate','Climate technology','dashboard','climate-tech','utility','split','list','technical',['#24527a','#38bdf8','#edf5fb','#ffffff','#1e344c','#718ba1'],['mono','sans'],'ac'],
  ['cool-air-co','Cool Air Co.','climate','Fresh cooling','playful','fresh-cool','centered','center','tiles','casual',['#2684a5','#8ee3ef','#eefbfc','#ffffff','#28515e','#7ba4ae'],['rounded','sans'],'thermostat'],
  ['arctic-repair','Arctic Repair','climate','Industrial service','service','repair-grid','utility','split','list','technical',['#334e68','#9fb3c8','#eef2f6','#ffffff','#26384a','#8293a3'],['mono','sans'],'filter'],
  ['gilded-hour','Gilded Hour','jewelry','Gilded luxury','dark','jewelry-luxury','classic','full','rail','luxury',['#2d2417','#d4af37','#171310','#211a12','#f8e9b0','#a58e5d'],['serif','sans'],'ring'],
  ['gem-edit','Gem Edit','jewelry','Editorial gemstone','editorial','gem-editorial','centered','split','masonry','editorial',['#5b3a70','#9bd1c7','#f5eff8','#fffbff','#352840','#8d7b96'],['serif','sans'],'pendant'],
  ['silver-story','Silver Story','jewelry','Silver minimal','minimal','silver-minimal','minimal','center','grid','minimal',['#59636e','#c0c8d0','#f4f5f6','#ffffff','#343b43','#92a0aa'],['sans','sans'],'bracelet'],
  ['rose-gold-atelier','Rose Gold Atelier','jewelry','Romantic edition','editorial','romantic-edition','classic','center','masonry','editorial',['#9a5d63','#e7b7a5','#fff4ef','#fffaf7','#4d3033','#a98683'],['serif','sans'],'jewelry'],
  ['timepiece-house','Timepiece House','watches','Watchmaker luxury','dark','watch-luxury','classic','full','rail','luxury',['#1f2933','#c6a15b','#12181e','#1d252d','#f3e7c9','#9c9487'],['serif','sans'],'watch'],
  ['chronograph-club','Chronograph Club','watches','Sport chronograph','dashboard','chronograph','utility','split','list','sport',['#1d3557','#e63946','#f1f5f9','#ffffff','#162436','#7c8da6'],['mono','sans'],'chrono'],
  ['quiet-time','Quiet Time','watches','Quiet minimal','minimal','watch-minimal','minimal','center','grid','minimal',['#6b705c','#d8c3a5','#f5f3ed','#fffefa','#393b32','#999487'],['serif','sans'],'watch'],
  ['training-ground','Training Ground','sports','Athletic statement','bold','athletic-hero','split','overlay','tiles','sport',['#202020','#d7ff36','#f5f5f0','#ffffff','#202020','#686868'],['display','sans'],'dumbbell'],
  ['run-cluster','Run Cluster','sports','Running editorial','editorial','running-split','classic','split','masonry','sport',['#d64932','#f4a261','#fff4e8','#fffaf4','#442d27','#9b7b6d'],['serif','sans'],'runner'],
  ['court-side','Court Side','sports','Court-side energy','retro','court-grid','split','overlay','tiles','sport',['#17453b','#f4a261','#f4f1e8','#ffffff','#20372f','#8b8c78'],['display','sans'],'ball'],
  ['yoga-yard','Yoga Yard','sports','Yoga calm','clinical','yoga-calm','centered','center','list','minimal',['#6b8f71','#d9c7a7','#f3f6ed','#fffef8','#3d5140','#89977f'],['serif','sans'],'block'],
  ['little-lark','Little Lark','baby','Playful softness','playful','baby-playful','centered','stack','tiles','casual',['#5b8def','#f6bd60','#fff7e8','#ffffff','#3d4c68','#939db0'],['rounded','sans'],'onesie'],
  ['tiny-treasure','Tiny Treasure','baby','Boutique keepsake','editorial','baby-boutique','classic','center','masonry','editorial',['#b56576','#e8c1a0','#fff5f1','#fffaf7','#513a3d','#a58b88'],['serif','sans'],'rattle'],
  ['growth-nursery','Growth Nursery','baby','Natural nursery','magazine','nursery-natural','centered','center','list','editorial',['#6d8b74','#d9c7a7','#f4f6ed','#fffef8','#3d4d3e','#8c9986'],['serif','sans'],'blanket'],
  ['playbox','Playbox','toys','Colourful play','playful','toy-color','split','stack','tiles','casual',['#6c5ce7','#fdcb6e','#fff9e8','#ffffff','#393552','#8b86a3'],['rounded','sans'],'bricks'],
  ['game-room','Game Room','toys','Retro game room','retro','retro-game','utility','overlay','grid','sport',['#3d315b','#ff6b6b','#f4e9da','#fffaf1','#30263f','#9b8ca7'],['mono','sans'],'car'],
  ['imagination-lab','Imagination Lab','toys','Creative play','bold','creative-toy','split','stack','tiles','casual',['#0984e3','#00b894','#fff8e7','#ffffff','#273c4d','#82949e'],['rounded','sans'],'art'],
  ['paper-back','Paper Back','books','Independent bookshop','editorial','book-editorial','classic','split','list','editorial',['#704214','#d9a441','#f8f1e5','#fffdf7','#3e2d1d','#95826d'],['serif','sans'],'book'],
  ['ink-quill','Ink & Quill','books','Stationery editorial','magazine','stationery-grid','centered','center','grid','editorial',['#263238','#c49a6c','#f5f1e8','#fffdf8','#263238','#8d8579'],['serif','sans'],'pen'],
  ['chapter-one','Chapter One','books','Literary split','editorial','literary-split','classic','split','masonry','editorial',['#4a4e69','#c9ada7','#f2eff4','#fffafd','#302f3d','#908a99'],['serif','sans'],'notebook'],
  ['maker-market','Maker Market','art','Handmade market','marketplace','maker-grid','classic','stack','tiles','casual',['#c44536','#f2c14e','#fff7e8','#fffdf8','#4b332b','#9c8372'],['rounded','sans'],'bowl'],
  ['clay-and-co','Clay & Co.','art','Ceramic editorial','editorial','ceramic-editorial','centered','split','masonry','editorial',['#9c6644','#ddb892','#f7f0e8','#fffaf4','#49362b','#9c8877'],['serif','sans'],'cup'],
  ['gallery-goods','Gallery Goods','art','Art gallery','gallery','gallery-art','minimal','full','rail','gallery',['#3d3d3d','#d4a373','#eeeae2','#fffefa','#2e2e2e','#918b83'],['serif','sans'],'print'],
  ['download-studio','Download Studio','digital','Digital clean','minimal','digital-clean','utility','split','grid','technical',['#3949ab','#7c4dff','#f1f3ff','#ffffff','#293069','#818bb0'],['sans','sans'],'template'],
  ['template-foundry','Template Foundry','digital','Creator templates','dashboard','template-grid','utility','split','list','technical',['#263238','#ffb300','#eceff1','#ffffff','#263238','#87949b'],['mono','sans'],'icons'],
  ['creative-assets','Creative Assets','digital','Asset bold','bold','asset-bold','split','overlay','tiles','bold',['#111111','#ff3d81','#f4f4f4','#ffffff','#111111','#777777'],['display','sans'],'social'],
  ['paw-pantry','Paw Pantry','pet','Pet nutrition','playful','pet-food','classic','stack','tiles','casual',['#8d6e63','#ffb74d','#fff8ed','#fffdf8','#4e3b33','#a08d82'],['rounded','sans'],'pet-food'],
  ['happy-tail','Happy Tail','pet','Accessory boutique','editorial','pet-accessory','centered','split','masonry','editorial',['#2a9d8f','#e9c46a','#f0faf7','#fffdf8','#28514b','#83a39c'],['serif','sans'],'lead'],
  ['vet-supply','Vet Supply','pet','Clinical pet care','clinical','vet-clinic','utility','split','list','technical',['#47788c','#a8dadc','#f0f7f8','#ffffff','#304b57','#829da6'],['sans','sans'],'bed'],
  ['general-store','General Store','general','Multi-category market','marketplace','general-market','classic','split','tiles','casual',['#6a4c93','#f2c14e','#f7f3e8','#fffdf8','#3e3547','#948a9d'],['rounded','sans'],'mug'],
  ['everyday-essential','Everyday Essential','general','Essential minimal','minimal','essential-minimal','minimal','center','grid','minimal',['#4f5d75','#d9c7a7','#f5f5f2','#fffefa','#36404d','#929aa5'],['sans','sans'],'lamp'],
  ['discovery-depot','Discovery Depot','general','Curated discovery','gallery','discovery-grid','utility','overlay','rail','gallery',['#355c7d','#f8b195','#eef3f6','#ffffff','#2e4053','#8b9baa'],['serif','sans'],'bag'],
  ['modern-market','Modern Market','general','Contemporary retail','dashboard','modern-market','utility','split','grid','technical',['#264653','#e9c46a','#f4f7f6','#ffffff','#264653','#829a9d'],['sans','sans'],'candle'],
];

if (rows.length !== 72) throw new Error(`Expected 72 theme rows, received ${rows.length}`);
const categories = new Set(Object.keys(categoryPresets));
const ids = new Set();
const layouts = new Set();
const themes = rows.map(([id, name, category, designStyle, family, layout, header, hero, productLayout, detailLayout, colors, fonts, motif]) => {
  if (!categories.has(category)) throw new Error(`Unknown category: ${category}`);
  if (ids.has(id) || layouts.has(layout)) throw new Error(`Duplicate theme identity: ${id} / ${layout}`);
  ids.add(id); layouts.add(layout);
  const preset = categoryPresets[category];
  const [primary, accent, background, surface, text, muted] = colors;
  const products = preset.products.map(([slug, productName, description, priceMinor, art], index) => ({
    slug, name: productName, description, priceMinor, currency: 'USD', art,
    category, compareAtPriceMinor: index === 1 ? priceMinor + 1200 : null,
  }));
  return {
    id, version: '1.0.0', name, category, designStyle, description: preset.description,
    designIdentity: `${designStyle} · ${layout.replaceAll('-', ' ')}`,
    family, layout, header, hero, productLayout, detailLayout,
    palette: { primary, accent, background, surface, text, muted },
    fonts: { heading: fonts[0], body: fonts[1] },
    motif, supportedSections: families[family], tags: [category, designStyle.toLowerCase().replaceAll(' ', '-'), family],
    features: ['responsive', 'accessible', 'lazy-images', 'cart-compatible', `${family}-layout`],
    sampleStore: {
      name: preset.store, slug: id, description: `${name} brings together ${preset.description.toLowerCase()}`,
      headline: `${name} — ${preset.headline}`, bannerText: `${name} · A considered edit for every day`,
    },
    sampleProducts: products,
  };
});

// Ensure the actual renderer has a distinct structural signature for every theme.
// Palette and artwork remain category-specific; duplicate structures are changed to
// the nearest unused combination rather than relying on a unique ID as a proxy.
const headerOptions = ['classic', 'centered', 'split', 'utility', 'minimal'];
const heroOptions = ['split', 'overlay', 'center', 'full', 'stack'];
const productOptions = ['grid', 'masonry', 'tiles', 'list', 'rail'];
const detailOptions = ['editorial', 'bold', 'minimal', 'luxury', 'technical', 'sport', 'gallery', 'casual'];
const structuralSignature = (theme) => JSON.stringify([theme.family, theme.header, theme.hero, theme.productLayout, theme.detailLayout, theme.fonts.heading, theme.fonts.body]);
const structuralSignatures = new Set();
for (const theme of themes) {
  if (!structuralSignatures.has(structuralSignature(theme))) {
    structuralSignatures.add(structuralSignature(theme));
    continue;
  }
  const original = { header: theme.header, hero: theme.hero, productLayout: theme.productLayout, detailLayout: theme.detailLayout };
  const distance = (candidate) => ['header', 'hero', 'productLayout', 'detailLayout'].reduce((sum, key) => sum + (candidate[key] === original[key] ? 0 : 1), 0);
  const candidates = [];
  for (const header of headerOptions) for (const hero of heroOptions) for (const productLayout of productOptions) for (const detailLayout of detailOptions) candidates.push({ header, hero, productLayout, detailLayout });
  candidates.sort((a, b) => distance(a) - distance(b));
  const replacement = candidates.find((candidate) => !structuralSignatures.has(structuralSignature({ ...theme, ...candidate })));
  if (!replacement) throw new Error(`No unused structural signature for ${theme.id}`);
  Object.assign(theme, replacement);
  structuralSignatures.add(structuralSignature(theme));
}
if (structuralSignatures.size !== themes.length) throw new Error('Theme structural signatures are not unique');

const output = `// Phase 5 built-in theme manifests. Generated by scripts/build-theme-catalog.mjs.\n// This file contains data only: no scripts, remote assets, or executable theme code.\nexport const THEME_CATALOG_VERSION = '1.0.0';\nexport const themes = ${JSON.stringify(themes, null, 2)};\nexport const themeCategories = ${JSON.stringify([...categories], null, 2)};\nexport function getTheme(id) { return themes.find((theme) => theme.id === id) ?? null; }\nexport function listThemes() { return themes; }\n`;
writeFileSync(new URL('../lib/themes/catalog.mjs', import.meta.url), output);
console.log(`Wrote ${themes.length} distinct theme manifests across ${categories.size} categories.`);
