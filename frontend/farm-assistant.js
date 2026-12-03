/* Farm Voice Local Field Guide — deterministic, offline topic matching. */
(() => {
  'use strict';

  const GUIDE = [
    {
      id: 'leaf_yellowing', topic: 'Yellowing leaves',
      phrases: ['yellow leaves', 'yellowing leaves', 'leaves turning yellow', 'leaves are turning yellow', 'yellow tomato leaves', 'why are my leaves yellow'],
      reply: () => 'Yellowing can have several causes: nitrogen or other nutrient shortage, waterlogged roots, drought, root damage, pests, viruses or normal ageing of older leaves. Check whether yellowing begins on older or newer leaves, whether veins remain green, and whether the soil is too wet or too dry. Compare several plants and inspect both leaf surfaces. A soil test and a clear symptom history are more useful than applying fertilizer immediately.'
    },
    {
      id: 'bacterial_spot', topic: 'Bacterial spot',
      phrases: ['bacterial spot', 'small dark spots on tomato', 'water soaked spots', 'dark angular leaf spots', 'tiny black spots on leaves'],
      reply: () => 'Bacterial spot can produce small dark, sometimes water-soaked or angular lesions that may merge and cause yellowing. It spreads through infected planting material, splashing water, wet foliage and contaminated tools. Avoid handling wet plants, reduce overhead watering, clean tools between suspect plants and remove badly affected material. Several leaf diseases look similar, so seek local confirmation before choosing a control product.'
    },
    {
      id: 'early_blight', topic: 'Early blight',
      phrases: ['early blight', 'concentric rings on leaves', 'target like rings', 'target shaped brown spots', 'brown rings on lower leaves'],
      reply: () => 'Early blight often causes brown lesions with concentric, target-like rings, commonly starting on older lower leaves with yellowing around them. The fungus can persist in crop debris and spores may move with wind and splashing rain. Remove badly affected lower leaves, keep foliage as dry as practical, mulch to reduce soil splash and rotate away from tomato-family crops where suitable. Confirm the pattern before treatment.'
    },
    {
      id: 'late_blight', topic: 'Late blight',
      phrases: ['late blight', 'fast spreading dark patches', 'large water soaked lesions', 'dark lesions spreading quickly', 'white growth under leaf'],
      reply: () => 'Late blight can cause rapidly expanding, dark water-soaked lesions; pale growth may appear on the underside in humid conditions. It can spread quickly in cool, wet weather. Avoid moving through wet plants, isolate suspect material where practical and contact your local KVK or plant-health specialist promptly if the pattern is spreading. Do not rely on a single photograph to confirm late blight.'
    },
    {
      id: 'septoria', topic: 'Septoria leaf spot',
      phrases: ['septoria leaf spot', 'many small round spots', 'small spots with pale centres', 'tiny dark spots with grey centres', 'round leaf spots with dark margins'],
      reply: () => 'Septoria leaf spot commonly appears as many small, round lesions with dark margins and pale grey or tan centres; tiny dark specks may occur inside older spots. It often begins on lower leaves and spreads by splashing water from infected debris. Remove heavily affected lower leaves, avoid overhead irrigation, mulch against soil splash and maintain airflow. Similar spotting diseases need visual confirmation.'
    },
    {
      id: 'leaf_mold', topic: 'Tomato leaf mold',
      phrases: ['leaf mold', 'tomato leaf mould', 'olive growth under leaves', 'grey mold on underside', 'yellow patches on upper leaf and mold below'],
      reply: () => 'Tomato leaf mold is favoured by high humidity and prolonged leaf wetness. Look for pale yellow patches on the upper leaf surface and olive-green to grey growth beneath. Improve ventilation and spacing, avoid wetting foliage late in the day, and remove badly affected leaves. Check the underside of several leaves; nutrient problems and other fungi can produce similar upper-surface yellowing.'
    },
    {
      id: 'spider_mites', topic: 'Spider mite damage',
      phrases: ['spider mites', 'fine webbing on leaves', 'tiny pale speckles', 'stippling on leaves', 'mites on tomato leaves'],
      reply: () => 'Spider mites can cause fine pale stippling, bronzing and, in heavier infestations, delicate webbing, often on leaf undersides. Inspect with a hand lens and check several leaves across the plant. Reduce dust and plant stress, conserve beneficial predators and ask a local extension specialist to confirm the pest and an appropriate management option. Do not identify mites from webbing alone.'
    },
    {
      id: 'yellow_leaf_curl', topic: 'Tomato yellow leaf curl virus',
      phrases: ['tomato yellow leaf curl', 'yellow leaf curl virus', 'curled yellow leaves', 'leaves curling upward and yellow', 'whitefly and leaf curl'],
      reply: () => 'Tomato yellow leaf curl virus may cause upward leaf curling, yellowing, smaller new leaves and stunted growth. Whiteflies can transmit the virus. There is no simple curative spray for an infected plant. Confirm the diagnosis locally, use healthy planting material, monitor whiteflies with locally approved integrated pest-management methods and remove confirmed infected plants where advised.'
    },
    {
      id: 'mosaic_virus', topic: 'Tomato mosaic virus',
      phrases: ['tomato mosaic virus', 'mosaic pattern on leaves', 'light and dark green patches', 'mottled green leaves', 'mosaic mottling'],
      reply: () => 'Mosaic symptoms can appear as irregular light and dark green areas, leaf distortion and uneven growth. Viruses, nutrient stress and chemical injury can look similar. Clean hands and tools before moving between plants, use certified clean seed and avoid saving seed from suspect plants. Ask an extension specialist to confirm the cause before removing plants or changing the crop plan.'
    },
    {
      id: 'healthy_leaf', topic: 'Healthy leaf appearance',
      phrases: ['healthy leaf', 'healthy plant', 'does this look healthy', 'no visible disease', 'leaf looks healthy', 'green leaf without spots'],
      reply: () => 'A uniformly green leaf with normal shape and no clear lesions, stippling, webbing or distortion is consistent with a healthy appearance. Keep checking new growth and both leaf surfaces, and compare more than one leaf from different parts of the plant. A single photograph cannot rule out early disease, root problems or nutrient stress.'
    },
    {
      id: 'wilting', topic: 'Wilting and drooping',
      phrases: ['plant is wilting', 'leaves are drooping', 'wilting leaves', 'plant looks wilted', 'tomato plant drooping'],
      reply: () => 'Wilting may result from dry soil, waterlogged roots, high heat, root injury or vascular disease. Check soil moisture at root depth and inspect whether the soil is saturated or dry before watering. If the plant remains wilted despite suitable moisture, or one side of the plant collapses, seek local diagnosis. Do not assume every wilted plant needs more water.'
    },
    {
      id: 'powdery_mildew', topic: 'Powdery mildew',
      phrases: ['powdery mildew', 'white powder on leaves', 'white dusty patches', 'white coating on leaf'],
      reply: () => 'Powdery mildew often forms white, powder-like patches on leaf surfaces. Check whether the coating can be distinguished from dust and inspect nearby plants. Improve airflow, avoid excessive crowding and remove badly affected leaves where appropriate. Other residues and diseases can look similar, so confirm the cause before using a fungicide and follow local product labels.'
    },
    {
      id: 'leaf_holes', topic: 'Chewing insect damage',
      phrases: ['holes in leaves', 'leaves are being eaten', 'chewed leaf edges', 'insects eating leaves', 'ragged holes on leaves'],
      reply: () => 'Irregular holes and ragged edges often indicate chewing insects, caterpillars or other feeding pests. Inspect the leaf undersides, growing tips and nearby stems, ideally in the early morning or evening. Identify the pest before acting, protect beneficial insects and use physical removal or locally recommended integrated pest management where suitable.'
    },
    {
      id: 'nitrogen', topic: 'Possible nitrogen deficiency',
      phrases: ['nitrogen deficiency', 'old leaves yellow first', 'older leaves pale yellow', 'nitrogen shortage', 'pale lower leaves'],
      reply: () => 'Nitrogen deficiency can cause older leaves to become uniformly pale green or yellow because nitrogen is mobile within the plant. However, waterlogging, root damage and natural ageing can produce similar signs. Review the crop stage and soil test, then use a locally recommended nutrient plan. Avoid adding nitrogen without checking the soil and crop requirement.'
    },
    {
      id: 'potassium', topic: 'Possible potassium deficiency',
      phrases: ['potassium deficiency', 'yellow leaf edges', 'brown leaf margins', 'scorched leaf edges', 'potassium shortage'],
      reply: () => 'Potassium shortage can cause yellowing or scorching along older leaf margins and may affect fruit quality. Salinity, drought and root problems can look similar. Check irrigation-water quality, soil moisture and a soil or tissue test before applying potash. Use a crop- and region-specific recommendation rather than a guessed dose.'
    },
    {
      id: 'blossom_end_rot', topic: 'Blossom-end rot',
      phrases: ['blossom end rot', 'black bottom of tomato', 'dark sunken patch on fruit bottom', 'tomato fruit black at bottom'],
      reply: () => 'Blossom-end rot appears as a dark, sunken, leathery area at the blossom end of tomato fruit. It is associated with inadequate calcium delivery to developing fruit, often linked to irregular water supply or root stress rather than simply low calcium in the soil. Keep moisture more consistent, protect roots and avoid excessive fertilizer salts. A soil test can guide any nutrient correction.'
    },
    {
      id: 'fruit_cracking', topic: 'Tomato fruit cracking',
      phrases: ['tomato fruit cracking', 'cracks on tomatoes', 'fruit splitting', 'tomatoes are splitting'],
      reply: () => 'Fruit cracking commonly follows a rapid change in water uptake, such as heavy rain or irrigation after a dry period. Maintain steadier soil moisture, mulch to buffer changes and harvest mature fruit promptly. Variety and temperature also matter. Do not respond by sharply reducing water; aim for a consistent schedule suited to soil and crop stage.'
    },
    {
      id: 'soil_structure', topic: 'Improving soil structure',
      phrases: ['improve soil structure', 'soil is hard and compact', 'improve soil health', 'increase organic matter', 'soil fertility improvement'],
      reply: () => 'Build soil structure gradually: retain suitable crop residues, add mature compost or well-rotted organic matter, keep living roots where practical, rotate crops and avoid working soil when it is too wet. Use cover crops where the local calendar allows. Organic inputs vary in nutrient content, so account for them in the farm nutrient plan and avoid applying fresh manure to edible crops.'
    },
    {
      id: 'soil_ph', topic: 'Soil pH',
      phrases: ['soil ph', 'soil is acidic', 'soil is alkaline', 'correct soil acidity', 'lime for soil'],
      reply: () => 'Soil pH affects nutrient availability and crop performance. First obtain a representative soil test that includes pH and, where relevant, electrical conductivity. Lime or other amendments should be selected from the laboratory recommendation, soil type and local guidance; avoid changing pH based only on a visual plant symptom.'
    },
    {
      id: 'soil_test', topic: 'Soil testing',
      phrases: ['soil test', 'test my soil', 'soil testing', 'which soil sample', 'soil sample collection'],
      reply: () => 'For a useful soil test, collect several small cores in a zig-zag pattern from a uniform field area at the depth recommended by your local laboratory. Avoid bunds, compost piles, fertilizer bands, wet patches and unusual spots. Mix the cores in a clean bucket, take the lab-required amount and label the field and sampling date. Ask the lab which tests are appropriate for your crop.'
    },
    {
      id: 'mulch', topic: 'Mulching',
      phrases: ['mulching', 'use mulch', 'mulch around plants', 'cover soil surface'],
      reply: () => 'Mulch can reduce evaporation, suppress weeds, moderate soil temperature and reduce soil splash onto lower leaves. Use clean, suitable material and keep it clear of direct stem contact. Choose the depth and timing for your crop and local conditions; avoid contaminated residues or material that may carry pests or disease.'
    },
    {
      id: 'watering_schedule', topic: 'Watering schedule',
      phrases: ['how often should i water', 'when should i water', 'watering schedule', 'how much should i water', 'when to irrigate'],
      reply: ctx => {
        let reply = 'Watering frequency depends on crop stage, root depth, soil texture, weather, rainfall and irrigation method. Check moisture in the active root zone rather than relying only on the soil surface. Prefer steady, crop-appropriate watering and avoid both prolonged saturation and repeated severe drying.';
        if (ctx.sensorFresh && Number.isFinite(ctx.soilPercent)) reply += ` The latest connected ESP32 soil reading is ${ctx.soilPercent.toFixed(0)}%. Treat it as a relative probe reading, and use your field calibration and crop needs to interpret it.`;
        if (ctx.wateringCycles7d != null) reply += ` Farm records show ${ctx.wateringCycles7d} completed watering cycle(s) in the last seven days.`;
        return reply;
      }
    },
    {
      id: 'overwatering', topic: 'Overwatering',
      phrases: ['overwatering', 'too much water', 'soil stays wet', 'waterlogged soil', 'over watered plant'],
      reply: () => 'Overwatering can reduce oxygen around roots and encourage root problems. Check moisture below the surface, drainage and whether irrigation is running longer than needed. Allow the root zone to drain according to soil type and crop needs; do not let plants repeatedly wilt. Yellow leaves alone are not enough to diagnose overwatering.'
    },
    {
      id: 'drip_irrigation', topic: 'Drip irrigation',
      phrases: ['drip irrigation', 'drip system', 'drip lines', 'emitters', 'micro irrigation'],
      reply: () => 'Drip irrigation places water near the root zone and can reduce evaporation and leaf wetting when designed and maintained correctly. Check filter condition, pressure, leaks and emitter uniformity. Schedule run time using crop demand, soil texture, root depth and measured application rate; verify actual output with a catch test rather than guessing from pump time.'
    },
    {
      id: 'rain_irrigation', topic: 'Irrigation after rainfall',
      phrases: ['irrigate after rain', 'water after rainfall', 'rain after irrigation', 'should i water if it rained', 'rainfall and watering'],
      reply: ctx => {
        let reply = 'Do not irrigate automatically just because the calendar says so after rain. Check rainfall amount, how deeply it infiltrated, soil texture, drainage and moisture in the active root zone. A light shower may not replace a full irrigation, while heavy rain may leave the root zone saturated.';
        if (ctx.weatherFresh && Number.isFinite(ctx.rainMm)) reply += ` The saved weather snapshot reports current precipitation near ${ctx.rainMm.toFixed(1)} mm; check how much rain actually reached the field before deciding whether to irrigate.`;
        return reply;
      }
    },
    {
      id: 'sensor_calibration', topic: 'Soil sensor calibration',
      phrases: ['calibrate soil sensor', 'soil sensor calibration', 'sensor shows 100', 'soil reading always 100', 'soil moisture sensor inaccurate', 'cal dry cal wet'],
      reply: () => 'For this Farm Voice controller, use the same probe in representative soil at the intended depth. Put irrigation in a safe manual/off state, capture CAL DRY in representative dry soil, then capture CAL WET in thoroughly watered soil at the same depth. The firmware uses those measured endpoints to map a relative 0–100% scale. Check common ground, the analogue signal wire and stable readings; do not treat generic ADC numbers as universal.'
    },
    {
      id: 'auto_thresholds', topic: 'ESP32 automatic watering thresholds',
      phrases: ['30 80 threshold', '30 percent and 80 percent', '30% 80%', 'auto watering threshold', 'pump starts at 30', 'pump stops at 80', 'why pump turns on at 30'],
      reply: () => 'The current Farm Voice ESP32 controller uses hysteresis: AUTO starts the pump when calibrated soil moisture is at or below 30%, and stops it when moisture reaches or exceeds 80%. Between those thresholds it retains the current automatic pump state. The ESP32 runs this logic locally; the website is only an optional monitor and command interface. Check the controller status and physical pump driver before relying on it in the field.'
    },
    {
      id: 'humidity_disease', topic: 'Humidity and leaf disease risk',
      phrases: ['high humidity', 'humidity causes disease', 'rain and leaf disease', 'wet leaves', 'leaf wetness'],
      reply: ctx => {
        let reply = 'Prolonged leaf wetness and high humidity can favour several fungal and bacterial leaf diseases, but weather alone does not identify a pathogen. Improve spacing and airflow, avoid unnecessary overhead irrigation, inspect lower and inner leaves and record symptom progression.';
        if (ctx.weatherFresh && Number.isFinite(ctx.humidityPercent)) reply += ` The saved weather snapshot shows relative humidity near ${ctx.humidityPercent.toFixed(0)}%. Use this as context alongside actual leaf wetness and field observations.`;
        else if (ctx.sensorFresh && Number.isFinite(ctx.sensorHumidityPercent)) reply += ` The connected DHT22 currently reports about ${ctx.sensorHumidityPercent.toFixed(0)}% air humidity. This is not a leaf-wetness measurement.`;
        return reply;
      }
    },
    {
      id: 'heat_stress', topic: 'Heat stress',
      phrases: ['heat stress', 'hot weather stress', 'leaves curling in heat', 'plant wilts in afternoon', 'sun scorch'],
      reply: ctx => {
        let reply = 'Heat stress can cause temporary midday wilting, leaf rolling, flower drop and sunscald on exposed fruit. Check whether plants recover in the evening, maintain even root-zone moisture, mulch where suitable and avoid fertilizer or pruning shocks during severe heat. Persistent wilt despite moist soil may indicate root or vascular disease.';
        if (ctx.weatherFresh && Number.isFinite(ctx.temperatureC)) reply += ` The saved weather snapshot is ${ctx.temperatureC.toFixed(1)}°C; compare it with the crop-specific heat guidance for your variety and growth stage.`;
        else if (ctx.sensorFresh && Number.isFinite(ctx.sensorTemperatureC)) reply += ` The connected DHT22 currently reads ${ctx.sensorTemperatureC.toFixed(1)}°C; this is the sensor's local air reading, not necessarily the leaf-surface temperature.`;
        return reply;
      }
    },
    {
      id: 'crop_rotation', topic: 'Crop rotation and sanitation',
      phrases: ['crop rotation', 'rotate crops', 'same crop every year', 'remove crop debris', 'field sanitation'],
      reply: () => 'Crop rotation can reduce the build-up of some soil- and residue-borne pests and diseases. Rotate with non-host crops where practical, remove or manage diseased residues appropriately, control volunteer host plants and use healthy seed and transplants. Rotation length and suitable crops depend on the pathogen and local farming system; ask your extension service for a host-specific plan.'
    },
    {
      id: 'aphids', topic: 'Aphids on crop plants',
      phrases: ['aphids', 'small green insects on leaves', 'tiny insects clustered on shoots', 'sticky honeydew on leaves', 'curled leaves with small insects'],
      reply: () => 'Aphids are small, soft-bodied insects often clustered on tender shoots and leaf undersides. Look for sticky honeydew, curled new growth and ants tending the colonies. Inspect several plants, conserve ladybirds and other natural enemies, remove small colonies with a directed water stream where suitable, and use only locally approved integrated pest-management options if pressure is high. Recheck after intervention.'
    },
    {
      id: 'whiteflies', topic: 'Whitefly monitoring',
      phrases: ['whiteflies', 'white fly', 'tiny white insects fly off plant', 'white insects under leaves', 'whitefly infestation'],
      reply: () => 'Whiteflies are tiny sap-feeding insects that usually gather on leaf undersides and flutter when plants are disturbed. Check several leaves, look for immature scales and sticky honeydew, and monitor trends with suitable yellow sticky cards. Remove heavily infested leaves where practical, conserve beneficial insects and ask a local extension specialist about approved integrated management. Whiteflies can spread some plant viruses.'
    },
    {
      id: 'thrips', topic: 'Thrips damage',
      phrases: ['thrips', 'silvery streaks on leaves', 'tiny slender insects', 'silver patches and black specks', 'flower thrips damage'],
      reply: () => 'Thrips feeding can leave silvery or bronze streaks, distorted young leaves and tiny dark faecal specks. Tap flowers or shoots over white paper and inspect growing points with a hand lens. Reduce weeds that act as hosts where appropriate, avoid unnecessary broad-spectrum sprays that harm predators, and confirm the insect before selecting a locally approved control.'
    },
    {
      id: 'leaf_miner', topic: 'Leaf miner trails',
      phrases: ['leaf miner', 'leaf miners', 'winding trails inside leaves', 'serpentine mines', 'squiggly tunnels in leaves'],
      reply: () => 'Leaf miners create pale, winding tunnels between the leaf surfaces. Hold the leaf to the light and look for a larva or dark frass inside the mine. Remove a limited number of badly mined leaves, avoid destroying natural parasitoids and monitor new growth. Widespread damage needs local pest identification before any treatment decision.'
    },
    {
      id: 'fruit_borer', topic: 'Fruit borer and caterpillar damage',
      phrases: ['fruit borer', 'caterpillar in tomato fruit', 'holes in tomato fruit', 'fruit worm', 'larvae inside fruit'],
      reply: () => 'Fruit borers and caterpillars may leave entry holes, frass and internal feeding damage in fruit. Inspect fruit, flowers and young shoots regularly, especially at dusk, and identify the larva where possible. Remove damaged fruit and visible caterpillars, monitor with locally recommended traps and use crop-specific integrated pest management guidance. Do not choose an insecticide from fruit damage alone.'
    },
    {
      id: 'root_knot', topic: 'Root-knot nematode signs',
      phrases: ['root knot nematode', 'root knots', 'knots on plant roots', 'root galls', 'swollen lumps on roots'],
      reply: () => 'Root-knot nematodes can cause bead-like galls on roots, uneven growth and wilting even when soil moisture seems adequate. Carefully inspect a sample of roots and compare affected and healthy plants. A soil or root sample sent to a diagnostic laboratory is more reliable than a leaf photo. Rotate with locally suitable non-host crops and use clean planting material according to extension advice.'
    },
    {
      id: 'fusarium_wilt', topic: 'Possible Fusarium wilt',
      phrases: ['fusarium wilt', 'one sided yellowing and wilt', 'vascular browning', 'plant wilts despite moist soil', 'tomato fusarium'],
      reply: () => 'Fusarium wilt may cause gradual yellowing, often beginning on lower leaves, persistent wilt and brown vascular tissue in a cut stem. Symptoms overlap with other wilt diseases and root stress. Avoid moving soil from suspect plants, clean tools, record affected rows and submit a stem/root sample for local confirmation before choosing resistant varieties or a crop rotation plan.'
    },
    {
      id: 'bacterial_wilt', topic: 'Possible bacterial wilt',
      phrases: ['bacterial wilt', 'sudden plant wilt', 'tomato bacterial wilt', 'wilt while soil is wet', 'bacterial streaming test'],
      reply: () => 'Bacterial wilt can cause rapid, lasting wilt while soil remains moist; vascular tissue may darken. It is difficult to distinguish from other wilt problems by photograph alone. Avoid moving soil or irrigation water from suspect plants, disinfect tools, mark affected areas and seek prompt local laboratory or KVK confirmation. Do not compost suspect diseased plants unless local guidance says it is safe.'
    },
    {
      id: 'root_rot', topic: 'Root rot and poor drainage',
      phrases: ['root rot', 'brown mushy roots', 'roots are rotting', 'roots smell bad', 'plant wilts in waterlogged soil'],
      reply: () => 'Root rot is a general symptom group associated with damaged, discoloured or soft roots and poor plant growth. Waterlogging, soil-borne pathogens and compaction can contribute. Check drainage and root condition on a representative plant, reduce prolonged saturation, clean tools and avoid reusing contaminated potting media. A laboratory diagnosis may be needed to identify the specific organism.'
    },
    {
      id: 'anthracnose', topic: 'Anthracnose fruit lesions',
      phrases: ['anthracnose', 'sunken circular spots on ripe fruit', 'dark sunken fruit lesions', 'concentric fruit rot', 'tomato anthracnose'],
      reply: () => 'Anthracnose often appears as small, sunken circular lesions on ripening fruit that may enlarge and develop dark spore structures in wet conditions. Avoid leaving overripe or diseased fruit in the field, handle fruit carefully, reduce fruit wetness and remove infected debris. Several fruit rots look alike; confirm the pathogen locally before a fungicide decision.'
    },
    {
      id: 'sunscald', topic: 'Sunscald on leaves or fruit',
      phrases: ['sunscald', 'white patch on sun exposed fruit', 'bleached dry patches on fruit', 'sunburn on tomato', 'sun exposed leaf scorch'],
      reply: () => 'Sunscald is usually a pale, bleached or papery damaged area on fruit or leaves exposed to intense direct sun, often after foliage loss. Maintain a healthy canopy, avoid sudden severe pruning and manage water stress consistently. Sunscald is not an infection; do not apply a pesticide for a purely sun-related injury.'
    },
    {
      id: 'blossom_drop', topic: 'Flower drop and poor fruit set',
      phrases: ['blossom drop', 'flowers falling off', 'tomato flowers not setting fruit', 'flowers dry and fall', 'poor fruit set'],
      reply: () => 'Flower drop and poor fruit set can be associated with high or low temperatures, irregular water supply, excess nitrogen, low light or pollination problems. Record daytime and night temperatures, inspect plant growth and keep root-zone moisture even. Avoid heavy nitrogen applications during flowering and discuss persistent problems with a local horticulture specialist.'
    },
    {
      id: 'phosphorus', topic: 'Possible phosphorus deficiency',
      phrases: ['phosphorus deficiency', 'phosphorus shortage', 'purple underside of leaves', 'purple leaves on young tomato plant', 'slow growth phosphorus'],
      reply: () => 'Phosphorus deficiency may cause slow growth and sometimes dark green or purplish leaves, particularly in cool soils. Similar colours can result from temperature or root stress. Check soil temperature, pH and a soil test before adding phosphate. Apply nutrients according to the crop recommendation and avoid placing concentrated fertilizer against roots.'
    },
    {
      id: 'magnesium', topic: 'Possible magnesium deficiency',
      phrases: ['magnesium deficiency', 'yellow between leaf veins', 'interveinal chlorosis on old leaves', 'green veins yellow leaf', 'magnesium shortage'],
      reply: () => 'Magnesium deficiency can cause interveinal yellowing on older leaves while the veins remain greener. It may be confused with other nutrient issues, virus symptoms or root stress. Check which leaf age is affected and confirm with soil or tissue testing. Avoid applying magnesium salts without considering soil pH, potassium levels and local crop recommendations.'
    },
    {
      id: 'iron', topic: 'Possible iron deficiency',
      phrases: ['iron deficiency', 'young leaves yellow but veins green', 'interveinal chlorosis on new leaves', 'yellow new growth', 'iron shortage'],
      reply: () => 'Iron deficiency often appears as interveinal yellowing on the youngest leaves, sometimes with veins remaining green. High soil pH, waterlogged roots and other root problems can limit iron uptake. Check soil pH, drainage and a soil or tissue test before applying micronutrients; a leaf photograph alone cannot confirm the cause.'
    },
    {
      id: 'damping_off', topic: 'Damping-off in seedlings',
      phrases: ['damping off', 'seedlings falling at soil line', 'seedling stems rot near soil', 'young seedlings collapse', 'seed tray seedlings dying'],
      reply: () => 'Damping-off can cause seedlings to rot near the soil line and collapse, especially in crowded, persistently wet trays. Use clean trays and growing media, provide drainage and airflow, avoid overwatering and sow at suitable depth. Remove collapsed seedlings and associated media carefully. A nursery specialist can help distinguish disease from heat or watering injury.'
    },
    {
      id: 'transplant_shock', topic: 'Transplant shock',
      phrases: ['transplant shock', 'plant wilts after transplant', 'seedling droops after planting', 'leaves wilt after moving plant', 'transplanted tomato stress'],
      reply: () => 'Transplant shock may cause temporary wilting, leaf droop or slowed growth as roots establish. Transplant during a cooler part of the day, water the root zone after planting, protect seedlings from harsh wind and sun for a short establishment period, and avoid damaging the root ball. Persistent or worsening wilt needs a check for root damage, water stress or disease.'
    },
    {
      id: 'salinity', topic: 'Salinity and irrigation water quality',
      phrases: ['salinity', 'salty irrigation water', 'white salt crust on soil', 'saline soil', 'electrical conductivity of water', 'water quality for irrigation'],
      reply: () => 'Excess salts can cause poor growth, leaf-edge scorch and water-stress symptoms even when soil looks moist. Check irrigation-water and soil electrical conductivity through a reliable test, review drainage and avoid adding fertilizer salts without a plan. Leaching is appropriate only where water quality and drainage permit; seek local advice before changing irrigation.'
    },
    {
      id: 'organic_matter', topic: 'Compost and soil organic matter',
      phrases: ['compost', 'organic matter', 'increase soil carbon', 'add farmyard manure', 'improve soil organic matter', 'decomposed manure'],
      reply: () => 'Well-matured compost or properly decomposed farmyard manure can improve soil structure, water handling and biological activity. Use mature material with known source and low contamination risk, incorporate according to the local crop plan and avoid fresh manure near harvest. Organic inputs supplement rather than replace balanced nutrient management and soil testing.'
    },
    {
      id: 'pesticide_safety', topic: 'Safe crop-protection product use',
      phrases: ['pesticide safety', 'spraying pesticide safely', 'safe pesticide use', 'mix pesticide', 'spray interval', 'protective equipment for spraying'],
      reply: () => 'Use a crop-protection product only when the pest or disease has been identified and the product is registered for that crop and use in your region. Follow the local label exactly for protective equipment, mixing, application rate, re-entry interval, pre-harvest interval, storage and disposal. Never mix products unless the label permits it, and keep people, animals and water sources protected.'
    }
  ];

  function normalize(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function findTopic(question) {
    const query = normalize(question);
    if (!query) return null;
    let best = null;
    for (const item of GUIDE) {
      let score = 0;
      for (const phrase of item.phrases) {
        const p = normalize(phrase);
        if (p && (` ${query} `).includes(` ${p} `)) score = Math.max(score, 10 + p.split(' ').length * 2 + p.length / 100);
      }
      if (score > (best?.score || 0)) best = score ? { item, score } : best;
    }
    return best?.item || null;
  }

  function getAnswer(question, context = {}) {
    const item = findTopic(question);
    if (!item) {
      return {
        matched: false,
        topic: 'Outside current guide',
        reply: `I could not match that wording to one of the ${GUIDE.length} topics in the offline Farm Voice field guide. Try asking about leaf symptoms, tomato diseases, pests, nutrient issues, soil testing, irrigation, ESP32 calibration or automatic pump thresholds. For a crop-specific diagnosis or a treatment decision, contact your local KVK or qualified agricultural specialist.`
      };
    }
    let reply = typeof item.reply === 'function' ? item.reply(context || {}) : item.reply;
    return { matched: true, topic: item.topic, id: item.id, reply };
  }

  window.FarmVoiceAssistant = Object.freeze({
    topicCount: GUIDE.length,
    topics: GUIDE.map(item => ({ id: item.id, topic: item.topic })),
    getAnswer
  });
})();
