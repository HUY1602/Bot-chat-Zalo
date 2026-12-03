/**
 * Quiz & Brain Teaser Service (Đố vui & Đố mẹo nhanh) for Zalo Bot
 * Supports A/B/C/D and direct text answers, hints, skips, streaks,
 * group leaderboard, and AI-generated topic questions with local bank fallback.
 */

const stateStore = require('./state-store');
const geminiService = require('./gemini-service');
const searchService = require('./search-service');

const ACTIVE_QUIZ_TTL_SECONDS = 10 * 60;
const STATS_TTL_SECONDS = 90 * 24 * 60 * 60;
const REPLACE_ACTIVE_GRACE_MS = 30 * 1000;
const SPEED_BONUS_WINDOW_MS = 15 * 1000;
const BASE_POINTS = 10;
const HINT_POINTS = 7;
const SPEED_BONUS_POINTS = 3;
const MAX_RECENT_QUESTIONS = 25;

const inMemoryStore = new Map();

const CURATED_QUIZZES = [
  // --- ĐỐ MẸO NHANH ---
  {
    id: 'meo_01',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì càng kéo lại càng ngắn?',
    options: { A: 'Sợi dây chun', B: 'Điếu thuốc lá', C: 'Cái thước dây', D: 'Cánh cửa kéo' },
    correctLetter: 'B',
    acceptedAnswers: ['điếu thuốc', 'thuốc lá'],
    hint: 'Thường gắn với người hay hút thuốc.',
    explanation: 'Điếu thuốc lá càng hút, càng kéo hơi thì điếu thuốc càng ngắn lại.'
  },
  {
    id: 'meo_02',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Bệnh gì mà bác sĩ giỏi đến mấy cũng phải "bó tay"?',
    options: { A: 'Cảm cúm', B: 'Đau đầu', C: 'Gãy tay', D: 'Đau răng' },
    correctLetter: 'C',
    acceptedAnswers: ['gãy tay', 'gãy xương tay'],
    hint: 'Nghĩa đen hoàn toàn của từ "bó tay".',
    explanation: 'Gãy tay thì bác sĩ bắt buộc phải băng bó, bó bột cái tay chứ sao nữa!'
  },
  {
    id: 'meo_03',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Con gì đập thì sống, mà không đập thì chết?',
    options: { A: 'Con muỗi', B: 'Con tim', C: 'Con gà', D: 'Con cá' },
    correctLetter: 'B',
    acceptedAnswers: ['tim', 'trái tim', 'con tim'],
    hint: 'Nằm ngay trong lồng ngực của mỗi người.',
    explanation: 'Con tim ngừng đập là ngừng sống luôn đó nha!'
  },
  {
    id: 'meo_04',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Thứ gì của bạn mà người khác dùng nhiều hơn cả bạn?',
    options: { A: 'Số điện thoại', B: 'Cái tên của bạn', C: 'Cái ví tiền', D: 'Mật khẩu Wi-Fi' },
    correctLetter: 'B',
    acceptedAnswers: ['tên', 'cái tên', 'tên của mình', 'tên của bạn'],
    hint: 'Mỗi lần ai đó gọi bạn, họ đều nhắc đến nó.',
    explanation: 'Tên là của mình nhưng người xung quanh gọi suốt ngày, mình ít tự gọi tên mình lắm.'
  },
  {
    id: 'meo_05',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì mà đi đứng cũng nằm, nằm xuống thì đứng?',
    options: { A: 'Cái gối', B: 'Bàn chân', C: 'Cái bóng', D: 'Đôi đũa' },
    correctLetter: 'B',
    acceptedAnswers: ['bàn chân', 'chân'],
    hint: 'Luôn chạm đất khi bạn bước đi.',
    explanation: 'Khi mình đứng hoặc đi thì bàn chân nằm ngang sát đất; khi mình nằm thì bàn chân lại dựng đứng lên.'
  },
  {
    id: 'meo_06',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Con đường nào dài nhất trên thế giới?',
    options: { A: 'Đường cao tốc Bắc Nam', B: 'Đường xích đạo', C: 'Đường đời', D: 'Đường về nhà' },
    correctLetter: 'C',
    acceptedAnswers: ['đường đời'],
    hint: 'Đi hết cả cuộc sống mới tới đích.',
    explanation: 'Đường đời dài dằng dặc suốt một kiếp người đó!'
  },
  {
    id: 'meo_07',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Ở Việt Nam, nơi nào có nhiều cây nhất nhưng lại chẳng có một chiếc lá nào?',
    options: { A: 'Rừng Cúc Phương', B: 'Bãi gỗ', C: 'Trên bàn cờ / cây số', D: 'Sa mạc' },
    correctLetter: 'B',
    acceptedAnswers: ['bãi gỗ', 'cửa hàng gỗ', 'xưởng gỗ'],
    hint: 'Cây đã bị cưa xẻ thành khúc hết rồi.',
    explanation: 'Bãi gỗ chất đầy "cây" gỗ mà làm gì còn chiếc lá nào nữa!'
  },
  {
    id: 'meo_08',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì không có chân, không có cánh mà vẫn leo núi ầm ầm?',
    options: { A: 'Con rắn', B: 'Con đường', C: 'Cơn mưa', D: 'Đám mây' },
    correctLetter: 'B',
    acceptedAnswers: ['con đường', 'đường đèo'],
    hint: 'Xe cộ đi theo nó để lên đỉnh.',
    explanation: 'Con đường đèo uốn lượn leo từ chân núi lên tận đỉnh núi.'
  },
  {
    id: 'meo_09',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Quần nào rộng nhất thế giới?',
    options: { A: 'Quần ống loe', B: 'Quần đảo', C: 'Quần chúng', D: 'Quần jean' },
    correctLetter: 'B',
    acceptedAnswers: ['quần đảo'],
    hint: 'Nằm ngoài biển khơi mênh mông.',
    explanation: 'Quần đảo trải dài cả vùng biển rộng lớn, quần nào đọ lại!'
  },
  {
    id: 'meo_10',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Con cua đỏ dài 10 cm chạy đua với con cua xanh dài 15 cm. Con nào về đích trước?',
    options: { A: 'Con cua xanh', B: 'Con cua đỏ', C: 'Về đích cùng lúc', D: 'Không con nào về' },
    correctLetter: 'A',
    acceptedAnswers: ['cua xanh', 'con cua xanh'],
    hint: 'Màu đỏ của cua thường xuất hiện khi nào?',
    explanation: 'Cua đỏ là cua đã bị luộc chín rồi, làm sao mà chạy đua được!'
  },
  {
    id: 'meo_11',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Một ly thủy tinh đựng đầy nước. Làm sao lấy nước dưới đáy ly mà không đổ nước ra ngoài và không dùng ống hút?',
    options: { A: 'Khoét lỗ dưới đáy ly', B: 'Nhúng khăn giấy xuống', C: 'Uống bớt phần nước ở trên', D: 'Đợi nước tự bay hơi' },
    correctLetter: 'C',
    acceptedAnswers: ['uống hết', 'uống bớt', 'uống nước'],
    hint: 'Đơn giản và thực tế cực kỳ.',
    explanation: 'Uống từ trên xuống tới đáy là lấy được nước dưới đáy, khỏi đổ giọt nào!'
  },
  {
    id: 'meo_12',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Sở thú bị cháy, hỏi con gì chạy ra ngoài đầu tiên?',
    options: { A: 'Con báo', B: 'Con hổ', C: 'Con người', D: 'Con chim' },
    correctLetter: 'C',
    acceptedAnswers: ['con người', 'người'],
    hint: 'Trong sở thú không chỉ có mỗi động vật hoang dã.',
    explanation: 'Khách tham quan và nhân viên sở thú là con người, thấy cháy là chạy đầu tiên luôn!'
  },
  {
    id: 'meo_13',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Trên thế giới, tháng nào có 28 ngày?',
    options: { A: 'Chỉ tháng 2', B: 'Tháng 2 và tháng 8', C: 'Tất cả 12 tháng', D: 'Chỉ năm nhuận mới có' },
    correctLetter: 'C',
    acceptedAnswers: ['tất cả', '12 tháng', 'tháng nào cũng có'],
    hint: 'Đọc kỹ câu hỏi: có ÍT NHẤT 28 ngày chứ không phải CHỈ có 28 ngày.',
    explanation: 'Tháng nào trong năm chẳng có ngày 28, tức là tất cả 12 tháng đều có!'
  },
  {
    id: 'meo_14',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Bánh gì không bao giờ ăn được dù đói đến mấy?',
    options: { A: 'Bánh xe', B: 'Bánh chưng', C: 'Bánh bò', D: 'Bánh giò' },
    correctLetter: 'A',
    acceptedAnswers: ['bánh xe'],
    hint: 'Nằm ở dưới gầm ô tô hoặc xe máy.',
    explanation: 'Bánh xe bằng cao su cứng ngắc, ăn vào là gãy răng liền.'
  },
  {
    id: 'meo_15',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì bạn không thể nhìn thấy bằng mắt thường nhưng lúc nào cũng ở ngay trước mặt bạn?',
    options: { A: 'Cái mũi', B: 'Tương lai', C: 'Không khí', D: 'Tình yêu' },
    correctLetter: 'B',
    acceptedAnswers: ['tương lai'],
    hint: 'Liên quan đến thời gian sắp tới.',
    explanation: 'Tương lai luôn ở phía trước nhưng không ai nhìn thấy được!'
  },
  {
    id: 'meo_16',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Lịch nào dài nhất?',
    options: { A: 'Lịch vạn niên', B: 'Lịch sử', C: 'Lịch âm', D: 'Lịch công tác' },
    correctLetter: 'B',
    acceptedAnswers: ['lịch sử'],
    hint: 'Kéo dài hàng nghìn năm của nhân loại.',
    explanation: 'Lịch sử kéo dài từ thuở khai thiên lập địa tới tận bây giờ!'
  },
  {
    id: 'meo_17',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì đen khi bạn mua nó, đỏ khi bạn dùng nó và xám xịt khi bạn vứt nó đi?',
    options: { A: 'Bút chì', B: 'Than đá / than củi', C: 'Cái chảo', D: 'Nhang' },
    correctLetter: 'B',
    acceptedAnswers: ['than', 'cục than', 'than củi', 'than đá'],
    hint: 'Dùng để nhóm bếp nướng thịt.',
    explanation: 'Than lúc mua màu đen, đốt lên cháy đỏ rực, tàn rồi biến thành tro xám.'
  },
  {
    id: 'meo_18',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Có một tàu điện chạy về hướng nam với tốc độ 80 km/h, gió thổi về hướng bắc. Hỏi khói tàu bay về hướng nào?',
    options: { A: 'Hướng bắc', B: 'Hướng nam', C: 'Hướng tây', D: 'Không có khói' },
    correctLetter: 'D',
    acceptedAnswers: ['không có khói'],
    hint: 'Đọc kỹ xem đó là tàu gì.',
    explanation: 'Tàu điện chạy bằng điện thì lấy đâu ra khói mà bay!'
  },
  {
    id: 'meo_19',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Nếu bạn đang chạy đua và bạn vừa vượt qua người đang đứng ở vị trí thứ 2, hỏi bạn đang đứng thứ mấy?',
    options: { A: 'Thứ nhất', B: 'Thứ hai', C: 'Thứ ba', D: 'Đồng hạng nhất' },
    correctLetter: 'B',
    acceptedAnswers: ['thứ hai', 'thứ 2', 'hạng 2'],
    hint: 'Bạn chiếm đúng chỗ của người bạn vừa vượt qua.',
    explanation: 'Vượt qua người thứ 2 thì bạn thế chỗ người đó — tức là đang đứng thứ 2 nha, không phải thứ nhất đâu!'
  },
  {
    id: 'meo_20',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Con gì mang được cả khúc gỗ to mà không mang nổi một viên sỏi nhỏ?',
    options: { A: 'Con voi', B: 'Con kiến', C: 'Con sông', D: 'Con tàu' },
    correctLetter: 'C',
    acceptedAnswers: ['con sông', 'dòng sông'],
    hint: 'Liên quan đến chuyện nổi và chìm.',
    explanation: 'Khúc gỗ nhẹ hơn nước nên nổi trên con sông trôi đi, còn viên sỏi nặng nên chìm nghỉm!'
  },
  {
    id: 'meo_21',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì càng nhiều người biết thì càng không còn giá trị nữa?',
    options: { A: 'Tiền bạc', B: 'Bí mật', C: 'Kiến thức', D: 'Mật khẩu' },
    correctLetter: 'B',
    acceptedAnswers: ['bí mật'],
    hint: 'Hai người biết là lộ rồi đó.',
    explanation: 'Bí mật mà cả làng đều biết thì đâu còn gọi là bí mật nữa!'
  },
  {
    id: 'meo_22',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Từ gì trong tiếng Việt mà 100% người Việt đều phát âm là "sai"?',
    options: { A: 'Từ "đúng"', B: 'Từ "sai"', C: 'Từ "lỗi"', D: 'Từ "nhầm"' },
    correctLetter: 'B',
    acceptedAnswers: ['từ sai', 'chữ sai', 'sai'],
    hint: 'Nghĩa đen đúng từng chữ luôn.',
    explanation: 'Chữ "sai" thì ai đọc chẳng phải phát âm là "sai"!'
  },
  {
    id: 'meo_23',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì vỡ ngay khi bạn chỉ cần cất tiếng gọi tên nó?',
    options: { A: 'Ly thủy tinh', B: 'Sự im lặng', C: 'Bong bóng xà phòng', D: 'Trái tim' },
    correctLetter: 'B',
    acceptedAnswers: ['im lặng', 'sự im lặng'],
    hint: 'Chỉ cần mở miệng nói là nó biến mất.',
    explanation: 'Chỉ cần cất tiếng nói là sự im lặng bị phá vỡ ngay lập tức.'
  },
  {
    id: 'meo_24',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Con gì có đầu dê nhưng mình ốc?',
    options: { A: 'Con kỳ lân', B: 'Con dốc', C: 'Con sên', D: 'Con tò vò' },
    correctLetter: 'B',
    acceptedAnswers: ['con dốc', 'dốc'],
    hint: 'Chơi chữ ghép chữ cái đầu và vần: D + ỐC.',
    explanation: 'Đầu chữ "Dê" là D, mình chữ "Ốc" là ỐC — ghép lại thành "Dốc" (con dốc)!'
  },
  {
    id: 'meo_25',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cầu gì không bắc qua sông, chẳng bắc qua suối mà ai cũng thích đi?',
    options: { A: 'Cầu vồng', B: 'Cầu hôn / Cầu may', C: 'Cầu thang', D: 'Cầu thủ' },
    correctLetter: 'C',
    acceptedAnswers: ['cầu thang'],
    hint: 'Nhà cao tầng nào cũng có.',
    explanation: 'Cầu thang không bắc qua sông suối nhưng giúp mình leo tầng mỗi ngày (ngoài ra còn cầu may, cầu hôn nữa!).'
  },
  {
    id: 'meo_26',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Có một bà cụ đi chợ, giữa đường gặp 3 con hổ, 2 con báo và 1 đàn sói. Hỏi sao bà cụ vẫn bình an vô sự?',
    options: { A: 'Bà biết võ công', B: 'Đó là thú nhồi bông / trong rạp xiếc', C: 'Bà đi vào ban ngày nên thú ngủ', D: 'Thú ăn no rồi' },
    correctLetter: 'B',
    acceptedAnswers: ['thú nhồi bông', 'tranh vẽ', 'sở thú'],
    hint: 'Chúng không phải thú hoang ngoài rừng thật.',
    explanation: 'Bà đi ngang sở thú hoặc tiệm bán thú nhồi bông thì làm sao bị tấn công được!'
  },
  {
    id: 'meo_27',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Cái gì có răng mà không bao giờ cắn?',
    options: { A: 'Cái lược', B: 'Con cá sấu', C: 'Con rắn', D: 'Cái cốc' },
    correctLetter: 'A',
    acceptedAnswers: ['cái lược', 'lược', 'cái cưa'],
    hint: 'Dùng để chải tóc mỗi sáng.',
    explanation: 'Cái lược có cả hàng răng nhưng chỉ dùng để chải tóc thôi.'
  },
  {
    id: 'meo_28',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Chữ gì mà càng bỏ bớt đi thì lại càng lớn lên?',
    options: { A: 'Chữ "Nặng"', B: 'Chữ "Nhỏ"', C: 'Chữ "Lớn"', D: 'Chữ "Dài"' },
    correctLetter: 'B',
    acceptedAnswers: ['chữ nhỏ', 'nhỏ'],
    hint: 'Trái nghĩa với lớn.',
    explanation: 'Bỏ bớt cái "nhỏ" đi thì chỉ còn lại cái lớn hơn thôi, haha!'
  },
  {
    id: 'meo_29',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Sáng đi 4 chân, trưa đi 2 chân, tối đi 3 chân là con gì?',
    options: { A: 'Con khỉ', B: 'Con người', C: 'Con gấu', D: 'Con mèo' },
    correctLetter: 'B',
    acceptedAnswers: ['con người', 'người'],
    hint: 'Câu đố kinh điển của Nhân Sư Sphinx.',
    explanation: 'Con người: lúc nhỏ (sáng) bò 4 chân, trưởng thành (trưa) đi 2 chân, về già (tối) chống thêm gậy thành 3 chân.'
  },
  {
    id: 'meo_30',
    mode: 'meo',
    topic: 'Đố mẹo',
    question: 'Loại nước giải khát nào chứa nhiều sắt và canxi nhất?',
    options: { A: 'Nước cam', B: 'Nước tăng lực', C: 'Cafe (Ca-Fe)', D: 'Trà sữa' },
    correctLetter: 'C',
    acceptedAnswers: ['cafe', 'cà phê'],
    hint: 'Ghép 2 ký hiệu hóa học Canxi và Sắt lại xem!',
    explanation: 'Canxi là Ca, Sắt là Fe — ghép lại thành Ca-Fe (cà phê) cực chuẩn!'
  },
  // --- ĐỐ VUI KIẾN THỨC ---
  {
    id: 'vui_01',
    mode: 'vui',
    topic: 'Khoa học vui',
    question: 'Hành tinh nào trong Hệ Mặt Trời quay quanh trục theo chiều ngược lại so với hầu hết các hành tinh khác (tức Mặt Trời mọc ở hướng Tây)?',
    options: { A: 'Sao Hỏa', B: 'Sao Kim', C: 'Sao Mộc', D: 'Sao Thủy' },
    correctLetter: 'B',
    acceptedAnswers: ['sao kim', 'venus'],
    hint: 'Đây cũng là hành tinh nóng nhất Hệ Mặt Trời.',
    explanation: 'Sao Kim (Venus) tự quay ngược chiều kim đồng hồ nếu nhìn từ cực Bắc, nên Mặt Trời mọc ở hướng Tây.'
  },
  {
    id: 'vui_02',
    mode: 'vui',
    topic: 'Địa lý Việt Nam',
    question: 'Tỉnh nào của Việt Nam có diện tích lớn nhất cả nước?',
    options: { A: 'Gia Lai', B: 'Sơn La', C: 'Nghệ An', D: 'Đắk Lắk' },
    correctLetter: 'C',
    acceptedAnswers: ['nghệ an'],
    hint: 'Thuộc vùng Bắc Trung Bộ, quê hương Bác Hồ.',
    explanation: 'Nghệ An có diện tích khoảng 16.486 km², lớn nhất trong các tỉnh thành Việt Nam.'
  },
  {
    id: 'vui_03',
    mode: 'vui',
    topic: 'Thiên nhiên',
    question: 'Loài động vật có vú nào duy nhất có khả năng bay thật sự (chứ không chỉ lượn)?',
    options: { A: 'Sóc bay', B: 'Dơi', C: 'Chồn bay', D: 'Chim cánh cụt' },
    correctLetter: 'B',
    acceptedAnswers: ['dơi', 'con dơi'],
    hint: 'Thường hoạt động về đêm và dùng sóng siêu âm để định vị.',
    explanation: 'Dơi là loài thú (động vật có vú) duy nhất biết bay chủ động nhờ đôi cánh màng da.'
  },
  {
    id: 'vui_04',
    mode: 'vui',
    topic: 'Công nghệ',
    question: 'Trong lập trình và máy tính, viết tắt "HTTP" có nghĩa là gì?',
    options: {
      A: 'HyperText Transfer Protocol',
      B: 'High Tech Transmission Process',
      C: 'Hyperlink Text Transport Path',
      D: 'Host Terminal Transfer Program'
    },
    correctLetter: 'A',
    acceptedAnswers: ['hypertext transfer protocol'],
    hint: 'Giao thức truyền tải siêu văn bản.',
    explanation: 'HTTP là viết tắt của HyperText Transfer Protocol — giao thức nền tảng của web.'
  },
  {
    id: 'vui_05',
    mode: 'vui',
    topic: 'Đời sống',
    question: 'Cơ quan nào trong cơ thể người tiêu thụ khoảng 20% tổng lượng oxy và năng lượng dù chỉ chiếm khoảng 2% trọng lượng cơ thể?',
    options: { A: 'Tim', B: 'Gan', C: 'Não bộ', D: 'Phổi' },
    correctLetter: 'C',
    acceptedAnswers: ['não', 'não bộ', 'bộ não'],
    hint: 'Trung tâm điều khiển mọi suy nghĩ của bạn.',
    explanation: 'Não bộ ngốn năng lượng cực khủng: chiếm ~2% cân nặng nhưng tiêu thụ tới ~20% năng lượng cơ thể.'
  },
  {
    id: 'vui_06',
    mode: 'vui',
    topic: 'Thể thao',
    question: 'Một trận đấu bóng đá 11 người tiêu chuẩn (không tính bù giờ hay hiệp phụ) kéo dài bao nhiêu phút?',
    options: { A: '80 phút', B: '90 phút', C: '100 phút', D: '120 phút' },
    correctLetter: 'B',
    acceptedAnswers: ['90', '90 phút'],
    hint: 'Gồm 2 hiệp, mỗi hiệp 45 phút.',
    explanation: 'Mỗi hiệp chính kéo dài 45 phút, tổng thời gian thi đấu chính thức là 90 phút.'
  },
  {
    id: 'vui_07',
    mode: 'vui',
    topic: 'Văn hóa Việt',
    question: 'Bánh chưng truyền thống ngày Tết của Việt Nam thường có hình gì và tượng trưng cho điều gì?',
    options: {
      A: 'Hình tròn — tượng trưng cho Mặt Trăng',
      B: 'Hình vuông — tượng trưng cho Đất',
      C: 'Hình tam giác — tượng trưng cho Núi',
      D: 'Hình chữ nhật — tượng trưng cho Sông'
    },
    correctLetter: 'B',
    acceptedAnswers: ['hình vuông', 'vuông'],
    hint: 'Nhớ sự tích Lang Liêu: bánh chưng và bánh giầy.',
    explanation: 'Bánh chưng hình vuông tượng trưng cho Đất, còn bánh giầy hình tròn tượng trưng cho Trời.'
  },
  {
    id: 'vui_08',
    mode: 'vui',
    topic: 'Khoa học vui',
    question: 'Ở điều kiện áp suất tiêu chuẩn, kim loại nào tồn tại ở thể lỏng ngay tại nhiệt độ phòng?',
    options: { A: 'Nhôm', B: 'Thủy ngân', C: 'Chì', D: 'Kẽm' },
    correctLetter: 'B',
    acceptedAnswers: ['thủy ngân', 'hg'],
    hint: 'Hay có trong nhiệt kế truyền thống.',
    explanation: 'Thủy ngân (Hg) nóng chảy ở khoảng -38,8 °C nên luôn ở thể lỏng ở nhiệt độ phòng.'
  },
  {
    id: 'vui_09',
    mode: 'vui',
    topic: 'Địa lý thế giới',
    question: 'Quốc gia nào có đường bờ biển dài nhất thế giới?',
    options: { A: 'Nga', B: 'Indonesia', C: 'Canada', D: 'Úc' },
    correctLetter: 'C',
    acceptedAnswers: ['canada'],
    hint: 'Quốc gia lá phong ở Bắc Mỹ.',
    explanation: 'Nhờ hàng chục nghìn hòn đảo ở Bắc Cực và Đại Tây Dương/Thái Bình Dương, Canada có bờ biển dài hơn 202.000 km.'
  },
  {
    id: 'vui_10',
    mode: 'vui',
    topic: 'Khoa học vui',
    question: 'Ánh sáng từ Mặt Trời mất khoảng bao lâu để truyền tới Trái Đất?',
    options: { A: 'Khoảng 8 giây', B: 'Khoảng 8 phút', C: 'Khoảng 8 giờ', D: 'Tức thì trong 0 giây' },
    correctLetter: 'B',
    acceptedAnswers: ['8 phút', 'khoảng 8 phút'],
    hint: 'Khoảng cách là 150 triệu km, tốc độ ánh sáng ~300.000 km/s.',
    explanation: 'Ánh sáng đi mất khoảng 8 phút 20 giây mới tới được Trái Đất.'
  },
  {
    id: 'vui_11',
    mode: 'vui',
    topic: 'Đố vui',
    question: 'Loài vật nào có tới 3 trái tim và máu màu xanh lam?',
    options: { A: 'Cá mập', B: 'Bạch tuộc', C: 'Cá heo', D: 'Tôm hùm' },
    correctLetter: 'B',
    acceptedAnswers: ['bạch tuộc'],
    hint: 'Có 8 xúc tu và rất thông minh.',
    explanation: 'Bạch tuộc có 3 trái tim (2 tim bơm máu qua mang, 1 tim bơm đi cơ thể) và máu chứa đồng nên có màu xanh lam.'
  },
  {
    id: 'vui_12',
    mode: 'vui',
    topic: 'Ẩm thực',
    question: 'Loại quả nào thực chất thuộc họ quả mọng (berry) theo phân loại thực vật học, trong khi dâu tây lại không phải?',
    options: { A: 'Quả chuối', B: 'Quả táo', C: 'Quả đào', D: 'Quả anh đào' },
    correctLetter: 'A',
    acceptedAnswers: ['chuối', 'quả chuối'],
    hint: 'Quả màu vàng dài, khỉ rất thích ăn.',
    explanation: 'Theo thực vật học, chuối (và cả cà chua, dưa hấu) là quả mọng thật sự, còn dâu tây thì không!'
  },
  {
    id: 'vui_13',
    mode: 'vui',
    topic: 'Công nghệ',
    question: 'Phím tắt nào trên Windows giúp hoàn tác (Undo) thao tác vừa làm?',
    options: { A: 'Ctrl + Y', B: 'Ctrl + Z', C: 'Ctrl + X', D: 'Ctrl + U' },
    correctLetter: 'B',
    acceptedAnswers: ['ctrl + z', 'ctrl z'],
    hint: 'Chữ cái cuối cùng trong bảng chữ cái tiếng Anh.',
    explanation: 'Ctrl + Z là phím tắt cứu cánh quốc dân để quay lại thao tác trước đó.'
  },
  {
    id: 'vui_14',
    mode: 'vui',
    topic: 'Địa lý Việt Nam',
    question: 'Đỉnh núi nào được mệnh danh là "Nóc nhà Đông Dương"?',
    options: { A: 'Bà Đen', B: 'Langbiang', C: 'Fansipan', D: 'Bạch Mã' },
    correctLetter: 'C',
    acceptedAnswers: ['fansipan', 'phan xi păng'],
    hint: 'Nằm ở dãy Hoàng Liên Sơn, Lào Cai.',
    explanation: 'Đỉnh Fansipan cao 3.147,3 m là đỉnh núi cao nhất bán đảo Đông Dương.'
  },
  {
    id: 'vui_15',
    mode: 'vui',
    topic: 'Âm nhạc & Giải trí',
    question: 'Trên đàn piano tiêu chuẩn đầy đủ (full-size), có tổng cộng bao nhiêu phím?',
    options: { A: '76 phím', B: '88 phím', C: '96 phím', D: '104 phím' },
    correctLetter: 'B',
    acceptedAnswers: ['88', '88 phím'],
    hint: 'Gồm 52 phím trắng và 36 phím đen.',
    explanation: 'Đàn piano tiêu chuẩn có đúng 88 phím (52 phím trắng + 36 phím đen).'
  },
  {
    id: 'vui_16',
    mode: 'vui',
    topic: 'Khoa học vui',
    question: 'Loại vitamin nào cơ thể người có thể tự tổng hợp chủ yếu khi tiếp xúc với ánh nắng mặt trời buổi sáng?',
    options: { A: 'Vitamin A', B: 'Vitamin C', C: 'Vitamin D', D: 'Vitamin K' },
    correctLetter: 'C',
    acceptedAnswers: ['vitamin d', 'd'],
    hint: 'Rất quan trọng cho việc hấp thụ canxi và chắc khỏe xương.',
    explanation: 'Tia UVB trong ánh nắng giúp da tổng hợp Vitamin D tự nhiên.'
  },
  {
    id: 'vui_17',
    mode: 'vui',
    topic: 'Lịch sử',
    question: 'Kinh đô của nước Đại Cồ Việt dưới thời Đinh Tiên Hoàng đặt ở đâu?',
    options: { A: 'Cổ Loa', B: 'Hoa Lư', C: 'Thăng Long', D: 'Phú Xuân' },
    correctLetter: 'B',
    acceptedAnswers: ['hoa lư'],
    hint: 'Thuộc tỉnh Ninh Bình ngày nay.',
    explanation: 'Năm 968, Đinh Bộ Lĩnh lên ngôi Hoàng đế và đóng đô tại Hoa Lư (Ninh Bình).'
  },
  {
    id: 'vui_18',
    mode: 'vui',
    topic: 'Thế giới',
    question: 'Thành phố nào trên thế giới nằm vắt ngang qua cả hai châu lục Á và Âu?',
    options: { A: 'Cairo', B: 'Istanbul', C: 'Athens', D: 'Baku' },
    correctLetter: 'B',
    acceptedAnswers: ['istanbul'],
    hint: 'Thành phố lớn nhất của Thổ Nhĩ Kỳ.',
    explanation: 'Istanbul nằm hai bên eo biển Bosphorus, nối liền châu Á và châu Âu.'
  }
];

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getActiveQuizKey(chatId) {
  return `zalo:quiz:active:${chatId}`;
}

function getStatsKey(chatId) {
  return `zalo:quiz:stats:${chatId}`;
}

function getLockKey(chatId) {
  return `zalo:quiz:lock:${chatId}`;
}

async function readStoreJson(key) {
  if (stateStore.hasRedis()) {
    const raw = await stateStore.command(['GET', key]);
    if (!raw) return null;
    try {
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      return null;
    }
  }

  const cached = inMemoryStore.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    inMemoryStore.delete(key);
    return null;
  }
  return structuredClone(cached.value);
}

async function writeStoreJson(key, value, ttlSeconds) {
  if (stateStore.hasRedis()) {
    await stateStore.command(['SET', key, JSON.stringify(value), 'EX', ttlSeconds]);
    return;
  }
  inMemoryStore.set(key, {
    value: structuredClone(value),
    expiresAt: Date.now() + ttlSeconds * 1000
  });
}

async function deleteStoreKey(key) {
  if (stateStore.hasRedis()) {
    await stateStore.command(['DEL', key]);
  }
  inMemoryStore.delete(key);
}

async function withChatQuizLock(chatId, fn) {
  const lockKey = getLockKey(chatId);
  const token = await stateStore.claim(lockKey, 10);
  if (!token) {
    return {
      ok: false,
      busy: true,
      message: '⏳ Nhịp này đang được xử lý cho người vừa gửi, thử lại sau 1 giây nha!'
    };
  }
  try {
    return await fn();
  } finally {
    await stateStore.release(lockKey, token).catch(() => {});
  }
}

function hasAiProvider() {
  return Boolean(process.env.LLM_API_KEY || process.env.GEMINI_API_KEY || process.env.FREEMODEL_API_KEY);
}

function formatQuestionMessage(quiz, extraHeader = '') {
  const badge = quiz.mode === 'meo' ? '🧠 ĐỐ MẸO NHANH' : '🎯 ĐỐ VUI NHANH';
  const topicLabel = quiz.topic ? ` · ${quiz.topic}` : '';
  const header = extraHeader ? `${extraHeader}\n\n` : '';
  return `${header}${badge}${topicLabel}\n\n❓ ${quiz.question}\n\nA. ${quiz.options.A}\nB. ${quiz.options.B}\nC. ${quiz.options.C}\nD. ${quiz.options.D}\n\n⚡ Reply tin nhắn này hoặc gõ A / B / C / D (hoặc /traloi <đáp án>) để giành điểm!\n💡 Gợi ý: /goiy | ⏭️ Bỏ qua: /boqua | 🏆 BXH: /bxh`;
}

function parseAiQuizJson(rawText, fallbackMode, fallbackTopic) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;

  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return null;
  }

  const question = String(parsed.question || '').trim();
  const opts = parsed.options || {};
  const normalizedOptions = {
    A: String(opts.A || opts.a || '').trim(),
    B: String(opts.B || opts.b || '').trim(),
    C: String(opts.C || opts.c || '').trim(),
    D: String(opts.D || opts.d || '').trim()
  };
  const correctLetter = String(parsed.correctLetter || parsed.answer || '').trim().toUpperCase();
  const hint = String(parsed.hint || '').trim();
  const explanation = String(parsed.explanation || '').trim();

  if (!question || !['A', 'B', 'C', 'D'].includes(correctLetter)) return null;
  const values = Object.values(normalizedOptions);
  if (values.some(v => !v) || new Set(values.map(normalizeText)).size < 4) return null;

  return {
    id: `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    mode: fallbackMode === 'meo' ? 'meo' : 'vui',
    topic: String(parsed.topic || fallbackTopic || (fallbackMode === 'meo' ? 'Đố mẹo' : 'Đố vui')).trim(),
    question,
    options: normalizedOptions,
    correctLetter,
    acceptedAnswers: Array.isArray(parsed.acceptedAnswers)
      ? parsed.acceptedAnswers.map(a => String(a || '').trim()).filter(Boolean)
      : [],
    hint: hint || 'Đọc thật kỹ từng chữ trong câu hỏi nhé!',
    explanation: explanation || `Đáp án đúng là ${correctLetter}. ${normalizedOptions[correctLetter]}.`
  };
}

async function generateQuizWithAI({ mode = 'mixed', topic = '', recentQuestions = [], generator = null }) {
  const effectiveMode = mode === 'meo' ? 'meo' : 'vui';
  const avoidList = recentQuestions.slice(-10).map((q, idx) => `${idx + 1}. ${q}`).join('\n');
  const modePrompt = effectiveMode === 'meo'
    ? 'Tạo 1 câu ĐỐ MẸO tiếng Việt cực duyên, lắt léo thông minh, chơi chữ hoặc tư duy ngược (không sáo rỗng, đáp án phải hợp lý tuyệt đối).'
    : 'Tạo 1 câu ĐỐ VUI kiến thức thú vị bằng tiếng Việt (hấp dẫn, bất ngờ nhưng phải chính xác 100% về mặt sự thật).';
  const topicLine = topic ? `Chủ đề bắt buộc: "${topic}".` : 'Chủ đề ngẫu nhiên thú vị phù hợp nhóm bạn bè/đồng nghiệp Việt Nam.';
  const avoidLine = avoidList ? `\nKhông lặp lại các câu hỏi gần đây:\n${avoidList}` : '';

  const prompt = `${modePrompt}\n${topicLine}${avoidLine}\n\nChỉ trả về DUY NHẤT 1 JSON object hợp lệ (không markdown, không giải thích ngoài JSON) theo cấu trúc:\n{\n  "topic": "Tên chủ đề ngắn 2-4 từ",\n  "question": "Nội dung câu hỏi tiếng Việt",\n  "options": { "A": "...", "B": "...", "C": "...", "D": "..." },\n  "correctLetter": "A",\n  "acceptedAnswers": ["từ khóa đáp án ngắn"],\n  "hint": "1 gợi ý khéo léo không làm lộ đáp án",\n  "explanation": "1 câu giải thích ngắn gọn, hài hước"\n}`;

  const raw = generator
    ? await generator(prompt)
    : await geminiService.generateAnswer(prompt, {
      systemInstruction: 'Bạn là biên tập viên câu hỏi đố vui tiếng Việt xuất sắc. Luôn trả về đúng 1 JSON object hợp lệ.',
      rawResponse: true,
      timeoutMs: 12000
    });

  return parseAiQuizJson(raw, effectiveMode, topic);
}

function pickLocalQuiz({ mode = 'mixed', topic = '', recentIds = [] }) {
  const recentSet = new Set(recentIds);
  let pool = CURATED_QUIZZES;

  if (mode === 'meo' || mode === 'vui') {
    pool = pool.filter(q => q.mode === mode);
  }

  if (topic) {
    const normTopic = normalizeText(topic);
    const topicMatched = pool.filter(q =>
      normalizeText(q.topic).includes(normTopic) || normalizeText(q.question).includes(normTopic)
    );
    if (topicMatched.length > 0) {
      pool = topicMatched;
    }
  }

  const freshPool = pool.filter(q => !recentSet.has(q.id));
  const candidates = freshPool.length > 0 ? freshPool : pool;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

async function selectQuiz({ mode = 'mixed', topic = '', stats = {}, preferLocal = false, generator = null }) {
  const effectiveMode = mode === 'mixed' ? (Math.random() < 0.5 ? 'meo' : 'vui') : mode;
  const recentIds = Array.isArray(stats.recentIds) ? stats.recentIds : [];
  const recentQuestions = Array.isArray(stats.recentQuestions) ? stats.recentQuestions : [];

  const shouldTryAi = Boolean(generator) || (!preferLocal && hasAiProvider() && (Boolean(topic) || Math.random() < 0.45));
  if (shouldTryAi) {
    try {
      const aiQuiz = await generateQuizWithAI({
        mode: effectiveMode,
        topic,
        recentQuestions,
        generator
      });
      if (aiQuiz) return aiQuiz;
    } catch (err) {
      console.warn('[Quiz] Không tạo được câu hỏi bằng AI, chuyển sang kho câu hỏi có sẵn:', err.message);
    }
  }

  return pickLocalQuiz({ mode: effectiveMode, topic, recentIds });
}

function getDefaultStats() {
  return {
    recentIds: [],
    recentQuestions: [],
    scores: {},
    lastWinnerKey: null,
    lastWinnerStreak: 0
  };
}

async function loadStats(chatId) {
  const saved = await readStoreJson(getStatsKey(chatId));
  return saved && typeof saved === 'object' ? { ...getDefaultStats(), ...saved } : getDefaultStats();
}

function formatCorrectSummary(quiz) {
  return `${quiz.correctLetter}. ${quiz.options[quiz.correctLetter]}`;
}

function displayPlayerName(name) {
  return name && name !== 'Thành viên' ? name : 'bạn';
}

function buildRevealAndSkipMessage(quiz, reason = 'skip') {
  const prefix = reason === 'timeout'
    ? '⏰ Câu trước hết giờ rồi nha!'
    : '⏭️ Đã bỏ qua câu hỏi vừa rồi!';
  return `${prefix}\n✅ Đáp án đúng: ${formatCorrectSummary(quiz)}\n💡 ${quiz.explanation}`;
}

async function startQuiz(chatId, options = {}) {
  const {
    mode = 'mixed',
    topic = '',
    senderName = 'Thành viên',
    preferLocal = false,
    generator = null
  } = options;

  return withChatQuizLock(chatId, async () => {
    const now = Date.now();
    const existing = await readStoreJson(getActiveQuizKey(chatId));
    let replacedHeader = '';

    if (existing && existing.expiresAt > now) {
      const ageMs = now - (existing.createdAt || now);
      if (ageMs < REPLACE_ACTIVE_GRACE_MS) {
        return {
          ok: true,
          reused: true,
          quiz: existing,
          message: formatQuestionMessage(
            existing,
            `⏳ Đang có câu hỏi chưa ai giải nè ${displayPlayerName(senderName)} ơi! Trả lời câu này trước đã nha (hoặc gõ /boqua để đổi câu):`
          )
        };
      }
      replacedHeader = buildRevealAndSkipMessage(existing, 'timeout');
    }

    const stats = await loadStats(chatId);
    const picked = await selectQuiz({ mode, topic, stats, preferLocal, generator });
    const activeQuiz = {
      ...picked,
      createdAt: now,
      expiresAt: now + ACTIVE_QUIZ_TTL_SECONDS * 1000,
      startedBy: displayPlayerName(senderName),
      hintUsed: false,
      attemptedPlayers: []
    };

    stats.recentIds = [...(stats.recentIds || []), picked.id].slice(-MAX_RECENT_QUESTIONS);
    stats.recentQuestions = [...(stats.recentQuestions || []), picked.question].slice(-MAX_RECENT_QUESTIONS);

    await writeStoreJson(getActiveQuizKey(chatId), activeQuiz, ACTIVE_QUIZ_TTL_SECONDS);
    await writeStoreJson(getStatsKey(chatId), stats, STATS_TTL_SECONDS);

    return {
      ok: true,
      reused: false,
      quiz: activeQuiz,
      message: formatQuestionMessage(activeQuiz, replacedHeader)
    };
  });
}

function extractCandidateAnswer(rawAnswer, quiz) {
  const trimmed = String(rawAnswer || '').trim();
  if (!trimmed) return { letter: null, text: '' };

  const letterMatch = trimmed.match(/^(?:đáp\s*án|dap\s*an|chọn|chon|câu|cau|ý|y)?\s*([a-d])(?:[\s.!):,\-].*)?$/iu);
  if (letterMatch && trimmed.length <= 24) {
    const letter = letterMatch[1].toUpperCase();
    // Avoid misclassifying short normal words starting with a-d when user typed text like "cá" or "bò"
    const rest = trimmed.replace(/^(?:đáp\s*án|dap\s*an|chọn|chon|câu|cau|ý|y)?\s*[a-d]/iu, '').trim();
    if (!rest || /^[\s.!):,\-]+$/u.test(rest) || /^(?:nha|nhé|nhe|nè|ne|ạ|a|đi|di|luôn|luon)$/iu.test(rest)) {
      return { letter, text: trimmed };
    }
  }

  const normalizedInput = normalizeText(trimmed);
  for (const [letter, optionText] of Object.entries(quiz.options || {})) {
    const normalizedOption = normalizeText(optionText);
    if (normalizedInput && normalizedInput === normalizedOption) {
      return { letter, text: trimmed };
    }
  }

  return { letter: null, text: trimmed };
}

function isAnswerCorrect(quiz, candidate) {
  if (candidate.letter && candidate.letter === quiz.correctLetter) {
    return true;
  }

  const normInput = normalizeText(candidate.text);
  if (!normInput) return false;

  const correctText = normalizeText(quiz.options?.[quiz.correctLetter]);
  if (normInput === correctText) return true;

  const accepted = Array.isArray(quiz.acceptedAnswers) ? quiz.acceptedAnswers : [];
  return accepted.some(ans => {
    const normAns = normalizeText(ans);
    return normAns && (normInput === normAns || normInput.includes(normAns));
  });
}

async function submitAnswer(chatId, { playerKey, playerName, answerText }) {
  const safeName = displayPlayerName(playerName);
  const safeKey = String(playerKey || safeName);

  return withChatQuizLock(chatId, async () => {
    const now = Date.now();
    const quiz = await readStoreJson(getActiveQuizKey(chatId));

    if (!quiz) {
      return {
        ok: false,
        reason: 'no_active_quiz',
        message: `Hiện chưa có câu đố nào đang mở nè ${safeName} ơi! Gõ /dovui hoặc /domeo để Bọt biển ra câu hỏi ngay nha 🎯`
      };
    }

    if (quiz.expiresAt <= now) {
      await deleteStoreKey(getActiveQuizKey(chatId));
      return {
        ok: false,
        reason: 'expired',
        message: `${buildRevealAndSkipMessage(quiz, 'timeout')}\n\nGõ /dovui hoặc /domeo để chơi câu mới nha! 🎯`
      };
    }

    const attempted = Array.isArray(quiz.attemptedPlayers) ? quiz.attemptedPlayers : [];
    if (attempted.includes(safeKey)) {
      return {
        ok: false,
        reason: 'already_attempted',
        message: `😅 ${safeName} hết lượt đoán ở câu này rồi nha, nhường cho các thành viên khác trổ tài đi nè! (Hoặc gõ /goiy / /boqua)`
      };
    }

    const candidate = extractCandidateAnswer(answerText, quiz);
    if (!isAnswerCorrect(quiz, candidate)) {
      quiz.attemptedPlayers = [...attempted, safeKey];
      const remainingSeconds = Math.max(30, Math.ceil((quiz.expiresAt - now) / 1000));
      await writeStoreJson(getActiveQuizKey(chatId), quiz, remainingSeconds);
      return {
        ok: true,
        correct: false,
        message: `🙅‍♀️ Tiếc quá, chưa đúng rồi ${safeName} ơi! Các thành viên khác thử đoán tiếp đi nè (hoặc gõ /goiy để xin gợi ý) ✨`
      };
    }

    // Correct answer! Award points, update streak, clear active quiz.
    const stats = await loadStats(chatId);
    const elapsedMs = now - (quiz.createdAt || now);
    const basePoints = quiz.hintUsed ? HINT_POINTS : BASE_POINTS;
    const speedBonus = elapsedMs <= SPEED_BONUS_WINDOW_MS ? SPEED_BONUS_POINTS : 0;

    const prevRecord = stats.scores[safeKey] || {
      name: safeName,
      points: 0,
      correct: 0,
      bestStreak: 0,
      updatedAt: now
    };

    const newStreak = stats.lastWinnerKey === safeKey ? (stats.lastWinnerStreak || 0) + 1 : 1;
    const streakBonus = newStreak >= 2 ? Math.min(newStreak - 1, 5) * 2 : 0;
    const totalEarned = basePoints + speedBonus + streakBonus;

    stats.scores[safeKey] = {
      name: safeName,
      points: (prevRecord.points || 0) + totalEarned,
      correct: (prevRecord.correct || 0) + 1,
      bestStreak: Math.max(prevRecord.bestStreak || 0, newStreak),
      updatedAt: now
    };
    stats.lastWinnerKey = safeKey;
    stats.lastWinnerStreak = newStreak;

    await deleteStoreKey(getActiveQuizKey(chatId));
    await writeStoreJson(getStatsKey(chatId), stats, STATS_TTL_SECONDS);

    const bonusTags = [];
    if (speedBonus > 0) bonusTags.push(`⚡ Nhanh tay +${speedBonus}`);
    if (streakBonus > 0) bonusTags.push(`🔥 Chuỗi ${newStreak} câu +${streakBonus}`);
    const bonusSuffix = bonusTags.length ? ` (${bonusTags.join(' · ')})` : '';
    const elapsedSec = Math.max(1, Math.round(elapsedMs / 1000));

    return {
      ok: true,
      correct: true,
      pointsEarned: totalEarned,
      totalPoints: stats.scores[safeKey].points,
      streak: newStreak,
      message: `🎉 CHUẨN LUÔN ${safeName.toUpperCase()} ƠI! (${elapsedSec}s)\n✅ Đáp án đúng: ${formatCorrectSummary(quiz)}\n💡 ${quiz.explanation}\n\n🏆 +${totalEarned} điểm${bonusSuffix} → Tổng: ${stats.scores[safeKey].points} điểm\n👉 Gõ /dovui hoặc /domeo để tiếp tục chiến câu mới nha! 🫧`
    };
  });
}

async function getHint(chatId, senderName = 'Thành viên') {
  const safeName = displayPlayerName(senderName);
  return withChatQuizLock(chatId, async () => {
    const now = Date.now();
    const quiz = await readStoreJson(getActiveQuizKey(chatId));
    if (!quiz || quiz.expiresAt <= now) {
      if (quiz) await deleteStoreKey(getActiveQuizKey(chatId));
      return {
        ok: false,
        message: `Chưa có câu đố nào đang mở nè ${safeName} ơi! Gõ /dovui hoặc /domeo để bắt đầu nha 🎯`
      };
    }

    if (!quiz.hintUsed) {
      quiz.hintUsed = true;
      const remainingSeconds = Math.max(30, Math.ceil((quiz.expiresAt - now) / 1000));
      await writeStoreJson(getActiveQuizKey(chatId), quiz, remainingSeconds);
    }

    return {
      ok: true,
      message: `💡 Gợi ý cho câu đang đố: ${quiz.hint}\n(Trả lời đúng sau khi xem gợi ý được ${HINT_POINTS} điểm cơ bản nha! ✨)`
    };
  });
}

async function skipQuiz(chatId, senderName = 'Thành viên') {
  const safeName = displayPlayerName(senderName);
  return withChatQuizLock(chatId, async () => {
    const quiz = await readStoreJson(getActiveQuizKey(chatId));
    if (!quiz) {
      return {
        ok: false,
        message: `Hiện không có câu đố nào để bỏ qua hết ${safeName} ơi! Gõ /dovui hoặc /domeo để chơi ván mới nha 🎯`
      };
    }

    await deleteStoreKey(getActiveQuizKey(chatId));
    return {
      ok: true,
      message: `${buildRevealAndSkipMessage(quiz, 'skip')}\n\n👉 Gõ /dovui hoặc /domeo để làm câu tiếp theo nha! 🫧`
    };
  });
}

async function getLeaderboard(chatId, { playerKey, playerName } = {}) {
  const stats = await loadStats(chatId);
  const entries = Object.entries(stats.scores || {})
    .map(([key, item]) => ({ key, ...item }))
    .sort((a, b) => (b.points - a.points) || (b.correct - a.correct) || (b.bestStreak - a.bestStreak));

  if (entries.length === 0) {
    return {
      ok: true,
      entries: [],
      message: `🏆 BẢNG XẾP HẠNG ĐỐ VUI NHÓM\n\nChưa có ai ghi điểm cả nè! Gõ /dovui hoặc /domeo để mở bát ngay nha 🎯🫧`
    };
  }

  const medals = ['🥇', '🥈', '🥉'];
  const topLines = entries.slice(0, 10).map((entry, idx) => {
    const rank = medals[idx] || `${idx + 1}.`;
    const streakNote = entry.bestStreak >= 2 ? ` · 🔥 Max chuỗi ${entry.bestStreak}` : '';
    return `${rank} ${entry.name}: ${entry.points} điểm (${entry.correct} câu đúng${streakNote})`;
  });

  let personalLine = '';
  const safeKey = playerKey ? String(playerKey) : null;
  if (safeKey) {
    const myIndex = entries.findIndex(e => e.key === safeKey);
    if (myIndex >= 10) {
      const me = entries[myIndex];
      personalLine = `\n\n📍 Hạng của ${displayPlayerName(playerName)}: #${myIndex + 1} (${me.points} điểm · ${me.correct} câu đúng)`;
    }
  }

  return {
    ok: true,
    entries,
    message: `🏆 BẢNG XẾP HẠNG ĐỐ VUI NHÓM\n\n${topLines.join('\n')}${personalLine}\n\n👉 Gõ /dovui hoặc /domeo để leo top tiếp nha! ✨`
  };
}

async function hasActiveQuiz(chatId) {
  if (!chatId) return false;
  const quiz = await readStoreJson(getActiveQuizKey(chatId));
  return Boolean(quiz && quiz.expiresAt > Date.now());
}

function looksLikeNonAnswerChat(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.startsWith('/') || raw.includes('?')) return true;
  if (typeof searchService.isBotInsultOrTaunt === 'function' && searchService.isBotInsultOrTaunt(raw)) {
    return true;
  }
  const unaccented = normalizeText(raw);
  return /^(?:chao|xin chao|hi|hello|hey|alo|cam on|thank|thanks|ok|okay|oke|bye|tam biet)\b/i.test(unaccented)
    || /\b(?:xem|gui|cho|doi|show)\b.{0,12}\b(?:anh|mat|hinh|avatar)\b/i.test(unaccented)
    || /^(?:ve|tao anh|phac hoa)\s+/i.test(unaccented);
}

/**
 * Phân tích xem tin nhắn của người dùng có phải lệnh hoặc câu trả lời Đố vui / Đố mẹo không
 * @param {string} userQuery
 * @param {object} [context]
 * @returns {object|null}
 */
function parseQuizCommand(userQuery, context = {}) {
  const text = String(userQuery || '').trim();
  if (!text) return null;
  const { activeQuiz = null, isReplyToQuiz = false } = context;

  // 1. Lệnh bắt đầu câu hỏi mới: /dovui, /quiz, /domeo
  const startCmd = text.match(/^\/(dovui|quiz|domeo)(?:\s+(.+))?$/i);
  if (startCmd) {
    const cmd = startCmd[1].toLowerCase();
    const rawTopic = (startCmd[2] || '').trim();
    const mode = cmd === 'domeo' ? 'meo' : (/^(?:mẹo|meo)$/i.test(rawTopic) ? 'meo' : 'mixed');
    const topic = /^(?:mẹo|meo|vui|ngẫu nhiên|random)$/i.test(rawTopic) ? '' : rawTopic;
    return { type: 'START', mode, topic };
  }

  // Ngôn ngữ tự nhiên rõ ràng muốn chơi đố vui / đố mẹo
  if (/^(?:cho\s+(?:anh|chị|em|nhóm|tụi\s+mình|mọi\s+người)\s+)?(?:chơi\s+|ra\s+|làm\s+)?(?:1\s+|một\s+)?(?:câu\s+)?(đố\s+vui|đố\s+mẹo|do\s+vui|do\s+meo)(?:\s+(?:đi|nào|nha|nhé|nè|với))?[.!]*$/iu.test(text)) {
    const isMeo = /mẹo|meo/i.test(text);
    return { type: 'START', mode: isMeo ? 'meo' : 'mixed', topic: '' };
  }

  // 2. Lệnh gợi ý, bỏ qua, xem bảng xếp hạng
  if (/^\/(?:goiy|hint)\b/i.test(text) || /^(?:cho\s+)?(?:xin\s+)?gợi\s+ý(?:\s+(?:đi|nha|em))?[.!]*$/iu.test(text)) {
    return { type: 'HINT' };
  }
  if (/^\/(?:boqua|skip|dapan)\b/i.test(text) || /^(?:bỏ\s+qua|đáp\s+án\s+(?:là\s+gì|đi))(?:\s+(?:nha|em))?[.!?]*$/iu.test(text)) {
    return { type: 'SKIP' };
  }
  if (/^\/(?:bxh|top|bangxephang|diem)\b/i.test(text) || /^(?:xem\s+)?(?:bảng\s+xếp\s+hạng|bxh|top\s+đố\s+vui)(?:\s+(?:đố\s+vui|nhóm))?[.!]*$/iu.test(text)) {
    return { type: 'LEADERBOARD' };
  }

  // 3. Lệnh trả lời tường minh: /traloi, /tl, /ans
  const explicitAns = text.match(/^\/(?:traloi|tl|ans|answer)\s+(.+)$/i);
  if (explicitAns) {
    return { type: 'ANSWER', answerText: explicitAns[1].trim() };
  }

  // 4. Trả lời tự nhiên khi nhóm đang có câu đố mở
  if (activeQuiz && activeQuiz.expiresAt > Date.now()) {
    const candidate = extractCandidateAnswer(text, activeQuiz);
    if (candidate.letter) {
      return { type: 'ANSWER', answerText: text };
    }

    const normText = normalizeText(text);
    const accepted = Array.isArray(activeQuiz.acceptedAnswers) ? activeQuiz.acceptedAnswers : [];
    const matchesAccepted = normText && accepted.some(ans => normalizeText(ans) === normText);
    if (matchesAccepted) {
      return { type: 'ANSWER', answerText: text };
    }

    if (isReplyToQuiz && text.length <= 60 && !looksLikeNonAnswerChat(text)) {
      return { type: 'ANSWER', answerText: text };
    }
  }

  return null;
}

async function getActiveQuiz(chatId) {
  if (!chatId) return null;
  const quiz = await readStoreJson(getActiveQuizKey(chatId));
  if (!quiz || quiz.expiresAt <= Date.now()) return null;
  return quiz;
}

async function clearQuizState(chatId) {
  if (!chatId) return;
  await Promise.all([
    deleteStoreKey(getActiveQuizKey(chatId)),
    deleteStoreKey(getStatsKey(chatId))
  ]);
}

async function handleQuizCommand(chatId, quizCmd, options = {}) {
  const { playerKey, senderName = 'Thành viên' } = options;
  if (!quizCmd) return null;

  switch (quizCmd.type) {
    case 'START':
      return {
        action: 'quizStart',
        ...(await startQuiz(chatId, {
          mode: quizCmd.mode,
          topic: quizCmd.topic,
          senderName
        }))
      };
    case 'HINT':
      return {
        action: 'quizHint',
        ...(await getHint(chatId, senderName))
      };
    case 'SKIP':
      return {
        action: 'quizSkip',
        ...(await skipQuiz(chatId, senderName))
      };
    case 'LEADERBOARD':
      return {
        action: 'quizLeaderboard',
        ...(await getLeaderboard(chatId, { playerKey, playerName: senderName }))
      };
    case 'ANSWER': {
      const result = await submitAnswer(chatId, {
        playerKey,
        playerName: senderName,
        answerText: quizCmd.answerText
      });
      return {
        action: result.correct ? 'quizCorrect' : 'quizAttempt',
        ...result
      };
    }
    default:
      return null;
  }
}

module.exports = {
  CURATED_QUIZZES,
  startQuiz,
  submitAnswer,
  getHint,
  skipQuiz,
  getLeaderboard,
  handleQuizCommand,
  getActiveQuiz,
  hasActiveQuiz,
  parseQuizCommand,
  clearQuizState,
  parseAiQuizJson
};
