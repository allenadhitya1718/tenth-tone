import i18n from 'i18next';

import ar from '../../i18n/locales/features/homeFeed.ar.json';
import en from '../../i18n/locales/features/homeFeed.en.json';
import es from '../../i18n/locales/features/homeFeed.es.json';
import fr from '../../i18n/locales/features/homeFeed.fr.json';
import hi from '../../i18n/locales/features/homeFeed.hi.json';
import id from '../../i18n/locales/features/homeFeed.id.json';
import tr from '../../i18n/locales/features/homeFeed.tr.json';
import ur from '../../i18n/locales/features/homeFeed.ur.json';
import zh from '../../i18n/locales/features/homeFeed.zh.json';

// The Home feed's own strings (namespace `homeFeed`), registered by the feed
// itself so the shared i18n index does not need editing. Safe to import
// before or after i18n.init: the bundles are added as soon as it is ready.
const BUNDLES = { ar, en, es, fr, hi, id, tr, ur, zh };

function add() {
  for (const [lng, bundle] of Object.entries(BUNDLES)) i18n.addResourceBundle(lng, 'translation', bundle, true, false);
}

if (i18n.isInitialized) add();
else i18n.on('initialized', add);
