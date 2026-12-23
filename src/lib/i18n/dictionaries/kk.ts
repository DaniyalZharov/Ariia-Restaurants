import type { Dictionary } from "../locales";

// Kazakh chrome copy is prototype text and needs native review before any
// owner-facing demo — same caveat as the rest of this project's KK copy.
// popularSectionTitle in particular has not been checked by a native
// speaker. The Step 9G service-request strings below are equally
// demo-quality and unreviewed.
export const kk: Dictionary = {
  siteDescription: "Қазақстан мейрамханаларына арналған электрондық мәзір",
  pageNotFound: "Бет табылмады",
  staffOrdersRussianSnapshot: "Ағылшын тілі қосылғанға дейін атаулар орыс тілінде сақталған",
  menuTitle: "Мәзір",
  staffTitle: "Қызметкерлер",
  tableLabel: "Үстел",
  localeToggleLabel: "Тіл",
  categoryNavLabel: "Мәзір санаттары",
  loading: "Жүктелуде…",
  emptyMenu: "Мәзір жақында қосылады",
  restaurantNotFound: "Мекеме табылмады",
  popularSectionTitle: "Танымал",
  closeLabel: "Жабу",
  requiredLabel: "Міндетті",
  quantityLabel: "Саны",
  totalLabel: "Барлығы",
  decreaseQuantityLabel: "Санын азайту",
  increaseQuantityLabel: "Санын көбейту",
  commentLabel: "Тағамға ескертпе",
  commentPlaceholder: "Мысалы: пиязсыз, тұздық бөлек",
  addToOrderLabel: "Тапсырысқа қосу",
  chooseRequiredOptionLabel: "Нұсқаны таңдаңыз",
  unavailableLabel: "Уақытша қолжетімсіз",
  callWaiterLabel: "Даяшыны шақыру",
  requestBillLabel: "Есепшот сұрау",
  serviceRequestPendingLabel: "Жіберілуде…",
  serviceRequestSentShortLabel: "✓ Жіберілді",
  serviceRequestFailedLabel:
    "Сұранысты жіберу мүмкін болмады. Қайталап көріңіз.",
  cartSummaryLabel: "Тапсырыста",
  cartOpenLabel: "Ашу",
  cartOpenAriaLabel: "Тапсырысты ашу",
  cartSheetTitle: "Тапсырысыңыз",
  cartUnknownItem: "Тағам қолжетімсіз",
  cartRemoveLabel: "Жою",
  orderPlaceLabel: "Тапсырыс беру",
  orderPlacingLabel: "Тапсырыс жіберілуде…",
  orderTableRequiredLabel:
    "Тапсырыс беру үшін үстелдегі QR-кодты сканерлеңіз.",
  orderSessionExpiredLabel:
    "Сессия уақыты аяқталды. Үстелдегі QR-кодты қайта сканерлеңіз.",
  orderQuantityOverflowLabel:
    "Бір тағамның саны тым көп. Санын азайтыңыз.",
  orderItemUnavailableLabel:
    "Тапсырыстағы бір нәрсе енді қолжетімсіз. Тапсырысты тексеріңіз.",
  orderPriceChangedTitle: "Бағалар өзгерді",
  orderPriceChangedExplanation:
    "Кейбір бағалар өзгерді. Тапсырыс бермес бұрын жаңа соманы тексеріңіз.",
  orderPreviousTotalLabel: "Бұрынғы сома",
  orderNewTotalLabel: "Жаңа сома",
  orderChangedItemsLabel: "Не өзгерді",
  orderAcceptNewTotalLabel: "Қабылдап, тапсырыс беру",
  orderBackToCartLabel: "Тапсырысқа қайту",
  orderGenericFailureLabel:
    "Тапсырысты рәсімдеу мүмкін болмады. Тексеріп, қайталап көріңіз.",
  // Deliberately does NOT say the order failed: without server-side
  // idempotency a lost response may still have created the order.
  orderNetworkUncertainLabel:
    "Тапсырысты растау мүмкін болмады. Қайталамас бұрын даяшыдан сұраңыз.",
  orderAcceptedTitle: "Тапсырыс қабылданды",
  orderAcceptedIdLabel: "Тапсырыс нөмірі",
  orderFullIdLabel: "Толық нөмір",
  orderDoneLabel: "Дайын",
  orderKeyUnavailableLabel:
    "Браузер тапсырыс нөмірін қауіпсіз жасай алмады. Бетті жаңартыңыз немесе мәзірді қайта ашыңыз.",
  orderNotSavedLocallyLabel:
    "Тапсырысты осы құрылғыда дайындау мүмкін болмады. Браузер параметрлерін тексеріп, қайталап көріңіз.",
  orderKeyConflictLabel:
    "Бұл тапсырыс басқа құраммен жіберілген. Қайта тапсырыс бермес бұрын даяшыдан сұраңыз.",
  orderPendingUnresolvedLabel:
    "Алдыңғы тапсырыс расталмаған. Жаңасын жібермес бұрын оны тексеріңіз.",
  orderPendingOtherTableLabel: "Аяқталмаған тапсырыс, үстел",
  orderResumeLabel: "Тапсырысты тексеру",
  staffLoginTitle: "Қызметкерлерге арналған кіру беті",
  staffEmailLabel: "Электрондық пошта",
  staffPasswordLabel: "Құпиясөз",
  staffSignInLabel: "Кіру",
  staffSigningInLabel: "Кіруде…",
  staffSignOutLabel: "Шығу",
  staffInvalidCredentialsLabel: "Пошта немесе құпиясөз қате.",
  staffThrottledLabel: "Тым көп әрекет. Кейінірек қайталаңыз.",
  staffGenericErrorLabel: "Кіру сәтсіз болды. Қайталап көріңіз.",
  staffNoAccessTitle: "Рұқсат орнатылмаған",
  staffNoAccessBody:
    "Аккаунт жасалды, бірақ әзірге бірде-бір мекеме тағайындалмаған. Ariia әкімшісіне хабарласыңыз.",
  staffRestaurantsLabel: "Сіздің мекемелеріңіз",
  staffOrdersTitle: "Қабылданған тапсырыстар",
  staffOrdersRecordedNotice:
    "Тапсырыстар Ariia-да сақталды. Асүйге немесе POS-жүйеге жіберілмеген.",
  staffOrdersTableLabel: "Үстел",
  staffOrdersEmptyTitle: "Әзірге тапсырыс жоқ",
  staffOrdersEmptyBody: "Жаңа тапсырыстар бетті жаңартқаннан кейін көрінеді.",
  staffOrdersErrorTitle: "Тапсырыстарды жүктеу мүмкін болмады",
  staffOrdersErrorBody:
    "Тапсырыстар тізімі қолжетімсіз. Бұл тапсырыс жоқ дегенді білдірмейді. Бетті жаңартыңыз немесе кейінірек көріңіз.",
  staffOrdersRefreshLabel: "Жаңарту",
  staffOrdersOlderLabel: "Ескі тапсырыстар",
  staffOrdersLatestLabel: "Жаңа тапсырыстарға",
  staffOrdersTimezoneLabel: "Уақыт — Алматы (UTC+5)",
  staffOrdersUnknownItemLabel: "Тағам мәзірде қолжетімсіз",
  staffOrdersUnknownModifierLabel: "Модификатор мәзірде қолжетімсіз",
  staffOrdersNoteLabel: "Ескертпе",
  staffUnavailableBody:
    "Қызмет уақытша қолжетімсіз. Бұл сіздің рұқсатыңызға байланысты емес. Кейінірек бетті жаңартып көріңіз.",
  staffOrdersLabelNoticeV2:
    "Тағам атаулары тапсырыспен бірге сақталады. Бұл өзгеріске дейін қабылданған тапсырыстарда атаулар ағымдағы мәзір бойынша көрсетілген — олар төменде белгіленген.",
  staffOrdersLegacyLabelsTag: "Атаулар ағымдағы мәзір бойынша",
  staffOrdersAcknowledgeLabel: "Қаралды деп белгілеу",
  staffOrdersAcknowledgedLabel: "Қаралды",
  staffOrdersNotAcknowledgedLabel: "Әлі қаралмады",
  staffOrdersAcknowledgedActorRemovedLabel: "аккаунт жойылған",
  staffOrdersAcknowledgeNotice:
    "«Қаралды» дегені қызметкер тапсырысты ашып, түймені басқанын білдіреді. Бұл асханаға жіберу, дайындау немесе төлем емес. Белгі бетті жаңартқаннан кейін мейрамхананың барлық қызметкерлеріне көрінеді және жойылмайды.",
  staffOrdersAcknowledgeStaleLabel:
    "Бұл тапсырысты белгілеу мүмкін болмады. Бетті жаңартыңыз — тізім ескірген болуы мүмкін.",
  staffOrdersAcknowledgeFailedLabel:
    "Белгі сақталмады. Тапсырыс белгіленбеді. Қайталап көріңіз.",
  staffOrdersFilterAllLabel: "Барлығы",
  staffOrdersFilterUnacknowledgedLabel: "Қаралмағандар",
  staffOrdersCountUnknownMark: "—",
  staffOrdersCountUnknownExplanation:
    "Қаралмаған тапсырыстар санын жүктеу мүмкін болмады. Бұл нөл емес.",
  staffOrdersCaughtUpTitle: "Барлық тапсырыс қаралды",
  staffOrdersCaughtUpBody:
    "Қаралмаған тапсырыс жоқ. Жаңалары бетті жаңартқаннан кейін көрінеді.",
  staffOrdersPageEmptyTitle: "Бұл бетте тапсырыс жоқ",
  staffOrdersPageEmptyBody:
    "Оларды қаралды деп белгілеген болуы мүмкін. Жаңа тапсырыстарға қайтыңыз.",
  staffOrdersAutoUpdatedAtLabel: "Жаңартылды",
  staffOrdersAutoUpdateLiveLabel: "автоматты түрде жаңартылады",
  staffOrdersAutoUpdatePartialLabel: "есептегіш қолжетімсіз",
  staffOrdersAutoUpdatePausedHiddenLabel: "жаңарту тоқтатылды",
  staffOrdersAutoUpdatePausedInteractionLabel:
    "тізіммен жұмыс істеп жатқанда жаңарту тоқтатылды",
  staffOrdersAutoUpdateOfflineLabel: "байланыс жоқ",
  staffOrdersAutoUpdateDelayedLabel: "жаңарту кешігіп тұр — қолмен жаңартыңыз",
  staffOrdersAutoUpdateStaleLabel:
    "деректер ескірген болуы мүмкін — қолмен жаңартыңыз",
  staffOrdersAutoUpdateUnavailableLabel: "жаңарту мүмкін болмады",
  staffOrdersAutoUpdateOffLabel: "бұл бетте автожаңарту өшірілген",
};
