export const ru = {
  siteDescription: "Электронное меню для ресторанов Казахстана",
  pageNotFound: "Страница не найдена",
  staffOrdersRussianSnapshot: "Названия сохранены на русском до добавления английского языка",
  menuTitle: "Меню",
  staffTitle: "Персонал",
  tableLabel: "Стол",
  localeToggleLabel: "Язык",
  categoryNavLabel: "Категории меню",
  loading: "Загрузка…",
  emptyMenu: "Меню скоро появится",
  restaurantNotFound: "Ресторан не найден",
  popularSectionTitle: "Популярное",
  closeLabel: "Закрыть",
  requiredLabel: "Обязательно",
  quantityLabel: "Количество",
  totalLabel: "Итого",
  decreaseQuantityLabel: "Уменьшить количество",
  increaseQuantityLabel: "Увеличить количество",
  commentLabel: "Комментарий к блюду",
  commentPlaceholder: "Например: без лука, соус отдельно",
  addToOrderLabel: "Добавить в заказ",
  chooseRequiredOptionLabel: "Выберите вариант",
  unavailableLabel: "Временно недоступно",
  callWaiterLabel: "Позвать официанта",
  requestBillLabel: "Попросить счёт",
  serviceRequestPendingLabel: "Отправляем…",
  serviceRequestSentShortLabel: "✓ Отправлено",
  serviceRequestFailedLabel: "Не удалось отправить запрос. Попробуйте ещё раз.",
  cartSummaryLabel: "В заказе",
  cartOpenLabel: "Открыть",
  cartOpenAriaLabel: "Открыть заказ",
  cartSheetTitle: "Ваш заказ",
  cartUnknownItem: "Позиция недоступна",
  cartRemoveLabel: "Удалить",
  orderPlaceLabel: "Оформить заказ",
  orderPlacingLabel: "Отправляем заказ…",
  orderTableRequiredLabel:
    "Отсканируйте QR-код на столе, чтобы оформить заказ.",
  orderSessionExpiredLabel:
    "Время сессии истекло. Отсканируйте QR-код на столе ещё раз.",
  orderQuantityOverflowLabel:
    "Слишком много порций одного блюда. Уменьшите количество.",
  orderItemUnavailableLabel:
    "Что-то из заказа больше недоступно. Проверьте, пожалуйста, заказ.",
  orderPriceChangedTitle: "Цены изменились",
  orderPriceChangedExplanation:
    "Некоторые цены изменились. Проверьте новую сумму перед оформлением.",
  orderPreviousTotalLabel: "Прежняя сумма",
  orderNewTotalLabel: "Новая сумма",
  orderChangedItemsLabel: "Что изменилось",
  orderAcceptNewTotalLabel: "Принять и заказать",
  orderBackToCartLabel: "Вернуться к заказу",
  orderGenericFailureLabel:
    "Не удалось оформить заказ. Проверьте его и попробуйте ещё раз.",
  // Deliberately does NOT say the order failed: without server-side
  // idempotency a lost response may still have created the order.
  orderNetworkUncertainLabel:
    "Не удалось подтвердить заказ. Уточните у официанта, прежде чем повторять.",
  orderAcceptedTitle: "Заказ принят",
  orderAcceptedIdLabel: "Номер заказа",
  // Opens a disclosure holding the server's exact order id. The short
  // reference shown above it is for reading aloud only.
  orderFullIdLabel: "Полный номер",
  orderDoneLabel: "Готово",
  // Step 13B.2 — submission safety. API error codes are never localized;
  // these are the guest-facing messages those codes map to.
  orderKeyUnavailableLabel:
    "Браузер не может безопасно создать номер заказа. Обновите страницу или откройте меню заново.",
  orderNotSavedLocallyLabel:
    "Не удалось подготовить заказ на этом устройстве. Проверьте настройки браузера и попробуйте ещё раз.",
  orderKeyConflictLabel:
    "Этот заказ уже отправлялся с другим составом. Уточните у официанта, прежде чем заказывать снова.",
  orderPendingUnresolvedLabel:
    "Предыдущий заказ не подтверждён. Проверьте его, прежде чем отправлять новый.",
  orderPendingOtherTableLabel: "Незавершённый заказ со стола",
  orderResumeLabel: "Проверить заказ",
  // Step 13C.1 — staff authentication. Guest-facing copy is untouched.
  staffLoginTitle: "Вход для персонала",
  staffEmailLabel: "Электронная почта",
  staffPasswordLabel: "Пароль",
  staffSignInLabel: "Войти",
  staffSigningInLabel: "Входим…",
  staffSignOutLabel: "Выйти",
  // Deliberately identical for an unknown account and a wrong password:
  // distinguishing them would confirm which addresses exist.
  staffInvalidCredentialsLabel: "Неверная почта или пароль.",
  staffThrottledLabel: "Слишком много попыток. Повторите позже.",
  staffGenericErrorLabel: "Не удалось выполнить вход. Попробуйте ещё раз.",
  staffNoAccessTitle: "Доступ не настроен",
  staffNoAccessBody:
    "Ваш аккаунт создан, но ни один ресторан пока не назначен. Обратитесь к администратору Ariia.",
  staffRestaurantsLabel: "Ваши рестораны",
  // Step 13C.2 — read-only staff order inbox.
  staffOrdersTitle: "Принятые заказы",
  // "Accepted" means Ariia recorded it. Nothing has been sent anywhere.
  staffOrdersRecordedNotice:
    "Заказы сохранены в Ariia. Они не переданы на кухню или в POS-систему.",
  staffOrdersTableLabel: "Стол",
  staffOrdersEmptyTitle: "Пока нет заказов",
  staffOrdersEmptyBody: "Новые заказы появятся здесь после обновления страницы.",
  staffOrdersErrorTitle: "Не удалось загрузить заказы",
  // Deliberately distinct from the empty state: a failure must never read as
  // "no orders".
  staffOrdersErrorBody:
    "Список заказов недоступен. Это не означает, что заказов нет. Обновите страницу или попробуйте позже.",
  staffOrdersRefreshLabel: "Обновить",
  staffOrdersOlderLabel: "Более старые заказы",
  staffOrdersLatestLabel: "К новым заказам",
  staffOrdersTimezoneLabel: "Время — Алматы (UTC+5)",
  staffOrdersUnknownItemLabel: "Блюдо недоступно в меню",
  staffOrdersUnknownModifierLabel: "Модификатор недоступен в меню",
  staffOrdersNoteLabel: "Комментарий",
  // A failed session/membership lookup — deliberately NOT phrased as a
  // credentials or membership problem, because we could not tell.
  staffUnavailableBody:
    "Сервис временно недоступен. Это не связано с вашим доступом. Попробуйте обновить страницу позже.",
  // Replaces the old blanket "all names are current-menu" claim, which stopped
  // being true once labels were snapshotted at acceptance.
  staffOrdersLabelNoticeV2:
    "Названия блюд сохраняются вместе с заказом. У заказов, принятых до этого изменения, названия показаны по текущему меню — они отмечены ниже.",
  staffOrdersLegacyLabelsTag: "Названия по текущему меню",
  // Staff acknowledgement. Every string here says SEEN and nothing more —
  // nothing may imply the kitchen received the order, started it, or that it
  // was paid for or completed.
  staffOrdersAcknowledgeLabel: "Отметить просмотренным",
  staffOrdersAcknowledgedLabel: "Просмотрено",
  staffOrdersNotAcknowledgedLabel: "Ещё не просмотрено",
  staffOrdersAcknowledgedActorRemovedLabel: "аккаунт удалён",
  staffOrdersAcknowledgeNotice:
    "«Просмотрено» означает только то, что сотрудник открыл заказ и нажал кнопку. Это не передача на кухню, не приготовление и не оплата. Отметка появляется у всех сотрудников ресторана после обновления страницы и не отменяется.",
  // Generic on purpose: never reveals whether an order exists elsewhere.
  staffOrdersAcknowledgeStaleLabel:
    "Не удалось отметить этот заказ. Обновите страницу — возможно, список устарел.",
  staffOrdersAcknowledgeFailedLabel:
    "Не удалось сохранить отметку. Заказ не отмечен. Попробуйте ещё раз.",
  // Inbox views. These are VIEWS over the same orders, not statuses.
  staffOrdersFilterAllLabel: "Все",
  staffOrdersFilterUnacknowledgedLabel: "Непросмотренные",
  // Shown in place of a number when the count could not be read. It must be
  // impossible to mistake for zero, hence a dash plus the explanation below
  // for screen readers.
  staffOrdersCountUnknownMark: "—",
  staffOrdersCountUnknownExplanation:
    "Количество непросмотренных заказов не удалось загрузить. Это не ноль.",
  // Everything acknowledged: good news, and a different thing from having no
  // orders at all.
  staffOrdersCaughtUpTitle: "Все заказы просмотрены",
  staffOrdersCaughtUpBody:
    "Непросмотренных заказов нет. Новые появятся здесь после обновления страницы.",
  // A cursor page that is now empty — never "нет заказов", which would be
  // false while earlier pages are full.
  staffOrdersPageEmptyTitle: "На этой странице заказов нет",
  staffOrdersPageEmptyBody:
    "Возможно, их уже отметили просмотренными. Вернитесь к новым заказам.",
  // Automatic updates. Every string states what is actually happening — none
  // of them promises a delivery time, and none claims success that was not
  // observed.
  staffOrdersAutoUpdatedAtLabel: "Обновлено",
  staffOrdersAutoUpdateLiveLabel: "обновляется автоматически",
  // The list is current; the count could not be read. Visibly partial.
  staffOrdersAutoUpdatePartialLabel: "счётчик недоступен",
  staffOrdersAutoUpdatePausedHiddenLabel: "обновление приостановлено",
  staffOrdersAutoUpdatePausedInteractionLabel:
    "обновление приостановлено, пока вы работаете со списком",
  staffOrdersAutoUpdateOfflineLabel: "нет соединения",
  staffOrdersAutoUpdateDelayedLabel:
    "обновление задерживается — обновите вручную",
  staffOrdersAutoUpdateStaleLabel:
    "данные могут быть устаревшими — обновите вручную",
  staffOrdersAutoUpdateUnavailableLabel: "не удалось обновить",
  staffOrdersAutoUpdateOffLabel: "автообновление выключено на этой странице",
} satisfies Record<string, string>;
