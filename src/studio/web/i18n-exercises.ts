import type { ExerciseId, NeckSector, NeckStrokeId } from "./exercises/types.js";
import { type Locale, getLocale } from "./i18n.js";

export interface LocalizedExerciseCopy {
  readonly name: string;
  readonly badge: string;
  readonly featuredTag?: string;
  readonly unitLabel: string;
  readonly estimatedDurationLabel: string;
  readonly framingHint: string;
  readonly steps: readonly string[];
}

export const EXERCISE_COPY: Readonly<
  Record<Locale, Readonly<Record<ExerciseId, LocalizedExerciseCopy>>>
> = {
  zh: {
    "neck-write": {
      name: "下巴写米",
      badge: "颈椎活络",
      unitLabel: "个",
      estimatedDurationLabel: "约 90 秒",
      framingHint: "正对镜头看屏幕中央，面部完整入镜，动作慢一点",
      steps: [
        "正对镜头看屏幕中央，保持静止完成校准",
        "跟着亮起方向用下巴写横、竖、撇、捺，每识别一步实时亮绿",
        "8 个方向全部亮绿即完成 1 个「米」，回正后再写下一个，共 10 个",
      ],
    },
    "shoulder-shrug": {
      name: "耸肩放松",
      badge: "肩颈解压",
      unitLabel: "次",
      estimatedDurationLabel: "约 55 秒",
      framingHint: "坐正或站直，面部与双肩入镜，双手自然放下",
      steps: [
        "坐正或站直，双手自然放下",
        "双肩同时向耳朵方向耸起，停一下",
        "慢慢放松落下，重复 20 次",
      ],
    },
    "side-bend": {
      name: "侧腰伸展",
      badge: "侧腰拉伸",
      unitLabel: "次",
      estimatedDurationLabel: "约 80 秒",
      framingHint: "坐正面向镜头，头部、双肩与抬起手臂入镜即可",
      steps: [
        "坐正面向镜头完成校准，举起外侧手臂过头顶",
        "跟着提示向目标侧轻轻弯腰拉伸，保持约 0.7 秒",
        "慢慢回正并换另一侧交替完成，共 20 次",
      ],
    },
    "neck-tilt": {
      name: "歪头拉伸",
      badge: "颈侧放松",
      unitLabel: "次",
      estimatedDurationLabel: "约 65 秒",
      framingHint: "正对镜头坐正，面部与双肩入镜，动作轻缓",
      steps: [
        "正对镜头坐正、双肩放平，保持静止完成校准",
        "保持肩膀不动，耳朵向提示方向轻轻靠拢并停顿一下",
        "缓慢回正头部再换另一侧交替拉伸，共 20 次",
      ],
    },
    "overhead-reach": {
      name: "举手伸展",
      badge: "上肢伸展",
      unitLabel: "次",
      estimatedDurationLabel: "约 65 秒",
      framingHint: "肩、肘、腕入镜即可",
      steps: [
        "双手自然放下，坐正或原地站立",
        "双腕举过耳线 / 头顶并保持约 1 秒",
        "慢慢放下双手回到肩下完成 1 次，共 20 次",
      ],
    },
    "chest-open": {
      name: "扩胸开肩",
      badge: "挺胸开肩",
      unitLabel: "次",
      estimatedDurationLabel: "约 50 秒",
      framingHint: "坐正或站直，双肩、双肘与双手入镜即可",
      steps: [
        "双手曲肘在胸前合拢，手腕与手肘保持在胸肩高度",
        "双臂向两侧展开成 W 字扩胸，夹紧肩胛骨停顿一下",
        "双手合拢回到胸前完成 1 次，共 20 次",
      ],
    },
    "punch-bag": {
      name: "沙袋出拳",
      badge: "虚拟沙袋",
      featuredTag: "互动",
      unitLabel: "拳",
      estimatedDurationLabel: "约 40 秒",
      framingHint: "坐姿直接面对屏幕即可，双肩与拳头入镜就行（无需露出手肘）",
      steps: [
        "坐正面向屏幕，抬起双拳（或单拳）入镜即可快速激活虚拟沙袋",
        "左右拳均可自由出击：直接击打屏幕中的虚拟沙袋，或正对镜头出直拳",
        "击中后稍微拉回拳头即可再次出击，连打满 20 拳完成解压",
      ],
    },
    squat: {
      name: "深蹲",
      badge: "步退全身",
      unitLabel: "次",
      estimatedDurationLabel: "约 75 秒",
      framingHint: "后退约 1-1.5 米，肩、髋、双膝入镜即可（无需拍到脚踝）",
      steps: [
        "后退约 1-1.5 米站直完成校准（拍到膝盖即可，无需脚踝）",
        "屈髋下蹲，膝盖朝脚尖方向",
        "起身完全站直完成 1 次，共 20 次",
      ],
    },
    "air-shot": {
      name: "空气投篮",
      badge: "丝滑压腕",
      featuredTag: "热门",
      unitLabel: "球",
      estimatedDurationLabel: "约 45 秒",
      framingHint: "坐正面向镜头，头顶上方留一点空间，双肩与投篮手入镜即可",
      steps: [
        "坐正面向屏幕，手放在胸前/下巴前做出虚拟抱球准备",
        "单手或双手标准跳投举过头顶压腕出手，触发空心入网特效",
        "收回投篮手回到胸前重新接球，连投 15 球完成热身",
      ],
    },
    "iron-shoulder": {
      name: "铁山靠",
      badge: "两年半功底",
      featuredTag: "玩梗",
      unitLabel: "靠",
      estimatedDurationLabel: "约 40 秒",
      framingHint: "坐姿或站姿均可，双肩完整入镜就行（正对或微侧身都可以）",
      steps: [
        "自然站直或坐正静止 0.35 秒，完成肩膀基准校准",
        "肩膀先往上顶过上方目标线（双肩或右肩起势均可）",
        "顺势向右侧微沉发力，把右肩往右顶进右侧蓝区 +1，连踩节奏做满 20 次",
      ],
    },
    kamehameha: {
      name: "龟派气功",
      badge: "中二蓄力",
      featuredTag: "玩梗",
      unitLabel: "发",
      estimatedDurationLabel: "约 50 秒",
      framingHint: "坐正面向镜头，双肩与双手完整入镜，向一侧收手蓄力",
      steps: [
        "双手合拢收在身体左侧或右侧腰胸旁，保持 0.25 秒凝聚蓝色气弹",
        "待能量球蓄满后，双手并拢向对侧或正前方猛力推出发射气功波",
        "再次收手到身侧蓄力连发，共发射 10 发龟派气功",
      ],
    },
    "ultraman-beam": {
      name: "奥特曼光线",
      badge: "光之巨人",
      featuredTag: "玩梗",
      unitLabel: "发",
      estimatedDurationLabel: "约 45 秒",
      framingHint: "坐正面向镜头，双肩、双肘与双手入镜即可，胸前留出比划空间",
      steps: [
        "双臂向两侧张开扩胸，为胸前彩色计时器充能（顺便开肩）",
        "双手在胸前迅速比出经典「十」字交叉手势（一小臂竖直、另一小臂横抵）",
        "保持十字姿势瞬间发射斯派修姆光线，再次张臂充能连发 12 发",
      ],
    },
  },
  en: {
    "neck-write": {
      name: 'Chin "Mi"',
      badge: "Neck Mobility",
      unitLabel: "reps",
      estimatedDurationLabel: "~90s",
      framingHint: "Face the camera at screen center, keep your face in frame, move slowly",
      steps: [
        "Face the camera center and hold still briefly to calibrate",
        "Follow each lit direction with your chin; each detected ray turns green",
        'Light all 8 rays to finish 1 "Mi", recenter, and repeat for 10 reps',
      ],
    },
    "shoulder-shrug": {
      name: "Shrugs",
      badge: "Neck & Trap Relief",
      unitLabel: "reps",
      estimatedDurationLabel: "~55s",
      framingHint: "Sit or stand upright with face and shoulders visible, arms relaxed",
      steps: [
        "Sit or stand upright with both arms relaxed at your sides",
        "Lift both shoulders toward your ears and pause briefly at the top",
        "Lower slowly back to baseline and repeat 20 times",
      ],
    },
    "side-bend": {
      name: "Side Bend",
      badge: "Side Stretch",
      unitLabel: "reps",
      estimatedDurationLabel: "~80s",
      framingHint: "Sit facing the camera with head, shoulders, and raised arm visible",
      steps: [
        "Sit upright to calibrate, then raise the outer arm overhead",
        "Lean gently toward the highlighted side and hold for ~0.7s",
        "Return to center and alternate sides for 20 reps total",
      ],
    },
    "neck-tilt": {
      name: "Neck Tilt",
      badge: "Lateral Neck",
      unitLabel: "reps",
      estimatedDurationLabel: "~65s",
      framingHint: "Sit upright facing the camera with face and level shoulders visible",
      steps: [
        "Sit tall with level shoulders and hold still to calibrate",
        "Keep shoulders level while gently tilting your ear toward the prompted side",
        "Return slowly to center and alternate sides for 20 reps",
      ],
    },
    "overhead-reach": {
      name: "Arm Raise",
      badge: "Upper Stretch",
      unitLabel: "reps",
      estimatedDurationLabel: "~65s",
      framingHint: "Keep shoulders, elbows, and wrists in frame",
      steps: [
        "Start seated or standing with arms relaxed down",
        "Raise both wrists above ear / head height and hold ~1s",
        "Lower arms back below shoulder level for 1 rep, 20 reps total",
      ],
    },
    "chest-open": {
      name: "Chest Open",
      badge: "Posture Reset",
      unitLabel: "reps",
      estimatedDurationLabel: "~50s",
      framingHint: "Sit or stand with shoulders, elbows, and hands visible",
      steps: [
        "Bring bent arms together at chest height",
        "Open wide into a W-shape, squeezing your shoulder blades briefly",
        "Bring hands back together at chest height for 1 rep, 20 reps total",
      ],
    },
    "punch-bag": {
      name: "Punch Bag",
      badge: "Stress Relief",
      featuredTag: "Play",
      unitLabel: "hits",
      estimatedDurationLabel: "~40s",
      framingHint: "Stay seated facing the screen with shoulders and fists visible (elbows optional)",
      steps: [
        "Sit facing the screen and raise one or both fists to activate the bag",
        "Punch freely with either hand: hit the virtual bag or throw straight jabs",
        "Pull your fist slightly back between hits and land 20 punches",
      ],
    },
    squat: {
      name: "Squats",
      badge: "Full Body",
      unitLabel: "reps",
      estimatedDurationLabel: "~75s",
      framingHint: "Step back 1-1.5m so shoulders, hips, and knees stay in frame (ankles optional)",
      steps: [
        "Step back 1-1.5m and stand upright to calibrate (knees visible, ankles optional)",
        "Hinge hips and squat down with knees tracking over toes",
        "Stand fully upright to count 1 rep, 20 reps total",
      ],
    },
    "air-shot": {
      name: "Air Shot",
      badge: "Clean Swish",
      featuredTag: "Hot",
      unitLabel: "shots",
      estimatedDurationLabel: "~45s",
      framingHint: "Stay seated with headroom above your head so shoulders and shooting hand stay visible",
      steps: [
        "Hold your hands in front of your chest / chin to load the imaginary basketball",
        "Shoot overhead with one or both hands and flick your wrist to trigger a swish",
        "Bring your shooting hand back to chest pocket and drain 15 shots",
      ],
    },
    "iron-shoulder": {
      name: "Iron Shoulder",
      badge: "2.5-Yr Classic",
      featuredTag: "Meme",
      unitLabel: "pops",
      estimatedDurationLabel: "~40s",
      framingHint: "Sit or stand with both shoulders clearly visible (front or angled stance both work)",
      steps: [
        "Hold still upright for 0.35s to calibrate your shoulder baseline",
        "Pop your shoulders UP past the top target bar first",
        "Snap your right shoulder to the RIGHT into the blue target pad for +1 (20 reps)",
      ],
    },
    kamehameha: {
      name: "Kamehameha",
      badge: "Anime Power",
      featuredTag: "Meme",
      unitLabel: "blasts",
      estimatedDurationLabel: "~50s",
      framingHint: "Sit facing the camera with both shoulders and hands visible",
      steps: [
        "Cup both hands close together at your left or right side for 0.25s to charge an orb",
        "Once charged, thrust both hands across or forward to unleash the energy beam",
        "Pull hands back to your side to recharge and fire 10 blasts",
      ],
    },
    "ultraman-beam": {
      name: "Spacium Beam",
      badge: "Hero Cross",
      featuredTag: "Meme",
      unitLabel: "beams",
      estimatedDurationLabel: "~45s",
      framingHint: "Sit facing the camera with shoulders, elbows, and hands visible",
      steps: [
        "Spread both arms wide open to charge your chest Color Timer (great chest stretch!)",
        "Cross your forearms in front of your chest into the iconic '+' Ultraman pose",
        "Hold briefly to fire the Spacium Beam, then spread wide again for 12 beams",
      ],
    },
  },
  ja: {
    "neck-write": {
      name: "あごで「米」",
      badge: "首ほぐし",
      unitLabel: "回",
      estimatedDurationLabel: "約 90 秒",
      framingHint: "カメラ正面で顔全体が映るようにし、ゆっくり動かします",
      steps: [
        "画面中央を見て静止し、キャリブレーションを完了します",
        "光る方向へあごをゆっくり動かすと、認識ごとに緑に点灯します",
        "8 方向すべて点灯で「米」1 回完了。中央に戻して計 10 回",
      ],
    },
    "shoulder-shrug": {
      name: "肩すくめ",
      badge: "肩こり解消",
      unitLabel: "回",
      estimatedDurationLabel: "約 55 秒",
      framingHint: "背筋を伸ばし、顔と両肩が映るようにして腕は自然に下ろします",
      steps: [
        "座ったまままたは立って、両腕を自然に下ろします",
        "両肩を耳に向かってすくめ、一番上で一瞬止めます",
        "ゆっくり脱力して下ろし、計 20 回繰り返します",
      ],
    },
    "side-bend": {
      name: "体側伸ばし",
      badge: "脇腹伸ばし",
      unitLabel: "回",
      estimatedDurationLabel: "約 80 秒",
      framingHint: "正面を向いて座り、頭・両肩・上げた腕が映れば OK です",
      steps: [
        "正面を向いてキャリブレーション後、外側の腕を頭上へ上げます",
        "表示側へゆっくり上体を倒し、約 0.7 秒キープします",
        "中央へ戻して左右交互に行い、計 20 回完了します",
      ],
    },
    "neck-tilt": {
      name: "首傾げ",
      badge: "首側面ほぐし",
      unitLabel: "回",
      estimatedDurationLabel: "約 65 秒",
      framingHint: "カメラ正面に座り、顔と水平な両肩が映るようにします",
      steps: [
        "正面を向き両肩を水平に保ってキャリブレーションします",
        "肩を上げずに、ガイド方向へ耳をゆっくり近づけて止めます",
        "ゆっくり頭を戻し、左右交互に計 20 回伸ばします",
      ],
    },
    "overhead-reach": {
      name: "挙手伸ばし",
      badge: "上半身伸ばし",
      unitLabel: "回",
      estimatedDurationLabel: "約 65 秒",
      framingHint: "肩・肘・手首が画面に入れば OK です",
      steps: [
        "座ったまままたは立って、両腕を自然に下ろします",
        "両手首を耳・頭より高く上げて約 1 秒キープします",
        "肩の下までゆっくり戻して 1 回。計 20 回行います",
      ],
    },
    "chest-open": {
      name: "胸開き",
      badge: "巻き肩ケア",
      unitLabel: "回",
      estimatedDurationLabel: "約 50 秒",
      framingHint: "両肩・両肘・両手が映るように正面を向きます",
      steps: [
        "肘を曲げて胸の前で両手を合わせ、胸〜肩の高さに保ちます",
        "両腕を左右へ開いて W 字にし、肩甲骨を寄せて一瞬止めます",
        "胸の前へ戻して 1 回完了。計 20 回繰り返します",
      ],
    },
    "punch-bag": {
      name: "サンドバッグ",
      badge: "ストレス発散",
      featuredTag: "体感",
      unitLabel: "発",
      estimatedDurationLabel: "約 40 秒",
      framingHint: "座ったまま画面正面で、両肩と拳が映れば OK（肘は不要）",
      steps: [
        "画面に向かって座り、拳を上げるとサンドバッグが起動します",
        "左右どちらでも自由にパンチ：画面のバッグを狙うか正面ストレート",
        "打ったら少し引いて連打し、20 発ヒットで完了です",
      ],
    },
    squat: {
      name: "スクワット",
      badge: "全身リフレッシュ",
      unitLabel: "回",
      estimatedDurationLabel: "約 75 秒",
      framingHint: "1-1.5m 下がり、肩・腰・両膝が映るようにします（足首不要）",
      steps: [
        "1-1.5m 下がって直立しキャリブレーションします（膝まで映れば OK）",
        "股関節からしゃがみ、膝はつま先の向きに揃えます",
        "しっかり立ち上がって 1 回。計 20 回行います",
      ],
    },
    "air-shot": {
      name: "エアシュート",
      badge: "華麗スウィッシュ",
      featuredTag: "人気",
      unitLabel: "本",
      estimatedDurationLabel: "約 45 秒",
      framingHint: "正面に座り、頭上に少し余裕を残して両肩と手が映れば OK",
      steps: [
        "胸の前で仮想ボールを構えてシュート体勢をとります",
        "片手または両手で頭上へリリースしてリングへ華麗にシュート",
        "胸前へ手を戻して次の構えへ。計 15 本決めてリフレッシュ",
      ],
    },
    "iron-shoulder": {
      name: "鉄山靠",
      badge: "二年半の技",
      featuredTag: "ネタ",
      unitLabel: "回",
      estimatedDurationLabel: "約 40 秒",
      framingHint: "座っても立っても OK。両肩が画面にしっかり映れば正面でも斜め向きでも認識します",
      steps: [
        "自然な姿勢で 0.35 秒静止して肩の基準位置を校正します",
        "まず肩を上へグッと突き上げて上の目標ラインを越えます",
        "そのまま右肩を右へ突き出して右側の青いパッドへ当てると +1。リズムよく計 20 回！",
      ],
    },
    kamehameha: {
      name: "かめはめ波",
      badge: "気弾チャージ",
      featuredTag: "ネタ",
      unitLabel: "発",
      estimatedDurationLabel: "約 50 秒",
      framingHint: "画面正面に座り、両肩と両手がしっかり映るようにします",
      steps: [
        "両手を左右どちらかの腰脇に集め、0.25 秒キープして青い気弾を溜めます",
        "満タンになったら両手を揃えて反対側または正面へ一気に突き出して発射",
        "再び横でチャージして連発、計 10 発放って気分爽快！",
      ],
    },
    "ultraman-beam": {
      name: "スペシウム光線",
      badge: "光の巨人",
      featuredTag: "ネタ",
      unitLabel: "発",
      estimatedDurationLabel: "約 45 秒",
      framingHint: "正面に座り、両肩・両肘・両手が胸前で映るようにします",
      steps: [
        "両腕を大きく左右に広げて胸開き＆カラータイマー充電",
        "胸の前で片腕を縦・もう片腕を横にして定番の「十」字ポーズ",
        "一瞬キープで光線発射！もう一度腕を広げて計 12 発放ちます",
      ],
    },
  },
  ko: {
    "neck-write": {
      name: '턱 "米" 쓰기',
      badge: "목 긴장 완화",
      unitLabel: "회",
      estimatedDurationLabel: "약 90초",
      framingHint: "카메라 정면을 보고 얼굴 전체가 화면에 나오게 천천히 움직이세요",
      steps: [
        "화면 중앙을 바라보고 잠시 멈춰 보정을 완료하세요",
        "불이 켜진 방향으로 턱을 움직이면 인식될 때마다 초록빛으로 바뀝니다",
        '8방향 모두 채우면 "米" 1회 완료, 중앙 복귀 후 총 10회 반복하세요',
      ],
    },
    "shoulder-shrug": {
      name: "어깨 으쓱",
      badge: "어깨 풀기",
      unitLabel: "회",
      estimatedDurationLabel: "약 55초",
      framingHint: "바르게 앉거나 서서 얼굴과 양어깨가 보이게 하고 팔은 자연스럽게 내리세요",
      steps: [
        "바르게 앉거나 서서 양팔을 자연스럽게 내립니다",
        "양어깨를 귀 쪽으로 동시에 끌어올려 잠시 멈춥니다",
        "천천히 힘을 빼고 내려놓으며 총 20회 반복합니다",
      ],
    },
    "side-bend": {
      name: "옆구리 늘리기",
      badge: "측면 스트레칭",
      unitLabel: "회",
      estimatedDurationLabel: "약 80초",
      framingHint: "정면을 향해 앉아 머리·어깨·들어 올린 팔이 화면에 들어오면 됩니다",
      steps: [
        "정면 보정 후 바깥쪽 팔을 머리 위로 들어 올립니다",
        "안내 방향으로 상체를 부드럽게 기울여 약 0.7초 유지합니다",
        "천천히 중앙으로 돌아와 양쪽 번갈아 총 20회 완료합니다",
      ],
    },
    "neck-tilt": {
      name: "목 기울이기",
      badge: "목 옆선 완화",
      unitLabel: "회",
      estimatedDurationLabel: "약 65초",
      framingHint: "정면을 보고 바르게 앉아 얼굴과 수평인 양어깨가 보이게 하세요",
      steps: [
        "정면을 보고 양어깨를 수평으로 유지해 보정을 마칩니다",
        "어깨는 고정한 채 안내 방향으로 귀를 부드럽게 기울여 잠시 멈춥니다",
        "천천히 중앙으로 돌아와 좌우 번갈아 총 20회 반복합니다",
      ],
    },
    "overhead-reach": {
      name: "만세 뻗기",
      badge: "상체 뻗기",
      unitLabel: "회",
      estimatedDurationLabel: "약 65초",
      framingHint: "어깨·팔꿈치·손목이 화면에 보이면 됩니다",
      steps: [
        "앉거나 선 자세에서 양팔을 자연스럽게 내립니다",
        "양손목을 귀/머리 위로 들어 올려 약 1초 유지합니다",
        "어깨 아래로 천천히 내려 1회 완료, 총 20회 반복합니다",
      ],
    },
    "chest-open": {
      name: "가슴 열기",
      badge: "굽은 어깨 펴기",
      unitLabel: "회",
      estimatedDurationLabel: "약 50초",
      framingHint: "앉거나 서서 양어깨·팔꿈치·손이 화면에 보이면 됩니다",
      steps: [
        "팔꿈치를 굽혀 가슴 앞에서 양손을 모으고 가슴·어깨 높이를 유지합니다",
        "양팔을 옆으로 펼쳐 W자 모양을 만들고 날개뼈를 살짝 모아 멈춥니다",
        "가슴 앞으로 다시 모아 1회 완료, 총 20회 반복합니다",
      ],
    },
    "punch-bag": {
      name: "샌드백 펀치",
      badge: "스트레스 해소",
      featuredTag: "체험",
      unitLabel: "타",
      estimatedDurationLabel: "약 40초",
      framingHint: "앉은 채 정면을 보고 양어깨와 주먹만 보이면 됩니다(팔꿈치 불필요)",
      steps: [
        "화면을 보고 앉아 주먹을 들어 올리면 가상 샌드백이 활성화됩니다",
        "좌우 자유롭게 타격: 화면의 샌드백을 치거나 정면 스트레이트를 뻗으세요",
        "타격 후 주먹을 살짝 당겼다 다시 뻗어 총 20타를 채우세요",
      ],
    },
    squat: {
      name: "스쿼트",
      badge: "전신 활력",
      unitLabel: "회",
      estimatedDurationLabel: "약 75초",
      framingHint: "1-1.5m 뒤로 물러나 어깨·골반·무릎이 보이게 서세요(발목 불필요)",
      steps: [
        "1-1.5m 뒤로 서서 보정을 완료하세요(무릎까지 보이면 충분합니다)",
        "골반을 접어 무릎이 발끝 방향을 향하도록 앉습니다",
        "완전히 일어서면 1회 완료, 총 20회 반복합니다",
      ],
    },
    "air-shot": {
      name: "에어 점프슛",
      badge: "클린 스워시",
      featuredTag: "인기",
      unitLabel: "골",
      estimatedDurationLabel: "약 45초",
      framingHint: "정면에 앉아 머리 위에 여유 공간을 두고 어깨와 슛하는 손이 보이면 됩니다",
      steps: [
        "가슴·턱 앞에서 가상 농구공을 잡는 자세로 준비합니다",
        "한 손 또는 양손으로 머리 위로 부드럽게 슛해 골대 이펙트를 터뜨리세요",
        "손을 가슴 앞으로 내려 재장전하며 총 15골을 성공하세요",
      ],
    },
    "iron-shoulder": {
      name: "철산고",
      badge: "2년 반 내공",
      featuredTag: "밈",
      unitLabel: "회",
      estimatedDurationLabel: "약 40초",
      framingHint: "앉거나 서서 양어깨가 잘 보이면 됩니다(정면·측면 각도 모두 인식)",
      steps: [
        "바른 자세로 0.35초 멈춰 어깨 기준 위치를 보정합니다",
        "먼저 어깨를 위로 톡 밀어 위쪽 목표선을 넘겨 주세요",
        "그대로 오른쪽 어깨를 오른쪽 파란 구역으로 힘차게 치면 +1! 리듬에 맞춰 총 20회",
      ],
    },
    kamehameha: {
      name: "에네르기파",
      badge: "기공 충전",
      featuredTag: "밈",
      unitLabel: "발",
      estimatedDurationLabel: "약 50초",
      framingHint: "정면을 향해 앉아 양어깨와 양손이 화면 안에 잘 보이게 하세요",
      steps: [
        "양손을 왼쪽이나 오른쪽 옆구리에 모아 0.25초 동안 에너지볼을 충전합니다",
        "충전이 끝나면 양손을 모은 채 반대쪽이나 앞으로 힘껏 밀어 광선을 발사하세요",
        "다시 옆구리로 모아 재충전하며 총 10발을 발사합니다",
      ],
    },
    "ultraman-beam": {
      name: "울트라맨 광선",
      badge: "빛의 거인",
      featuredTag: "밈",
      unitLabel: "발",
      estimatedDurationLabel: "약 45초",
      framingHint: "정면에 앉아 양어깨·팔꿈치·손이 화면에 들어오도록 하세요",
      steps: [
        "양팔을 양옆으로 활짝 펼쳐 가슴을 열고 컬러 타이머를 충전합니다",
        "가슴 앞에서 한 팔은 세로, 한 팔은 가로로 '+' 십자 포즈를 취하세요",
        "잠시 유지하면 스페시움 광선 발사! 다시 팔을 펼쳐 총 12발을 발사합니다",
      ],
    },
  },
};

export function getLocalizedExercise(
  id: ExerciseId,
  locale: Locale = getLocale(),
): LocalizedExerciseCopy {
  return EXERCISE_COPY[locale]?.[id] ?? EXERCISE_COPY.zh[id];
}

const EXERCISE_GROUPS: Readonly<
  Record<
    Locale,
    {
      deskTitle: string;
      activeTitle: string;
      funTitle: string;
      countFmt: (count: number) => string;
    }
  >
> = {
  zh: {
    deskTitle: "工位热身 · 无需挪座",
    activeTitle: "燃脂解压 · 略留空间",
    funTitle: "趣味玩梗 · 快乐摸鱼",
    countFmt: (count) => `${count} 项`,
  },
  en: {
    deskTitle: "Desk Warm-up · Seated",
    activeTitle: "Active Relief · Room to Move",
    funTitle: "Fun Memes · Seated Play",
    countFmt: (count) => `${count}`,
  },
  ja: {
    deskTitle: "デスク体操 · 座ったまま",
    activeTitle: "アクティブ · ストレス発散",
    funTitle: "ネタ系 · 楽しくリフレッシュ",
    countFmt: (count) => `${count} 種目`,
  },
  ko: {
    deskTitle: "자리 스트레칭 · 앉아서",
    activeTitle: "활력 해소 · 가벼운 공간",
    funTitle: "밈 운동 · 유쾌한 휴식",
    countFmt: (count) => `${count}개`,
  },
};

export function getExerciseGroupCopy(
  category: "desk" | "active" | "fun",
  count: number,
  locale: Locale = getLocale(),
): { title: string; countLabel: string } {
  const table = EXERCISE_GROUPS[locale] ?? EXERCISE_GROUPS.zh;
  return {
    title:
      category === "desk"
        ? table.deskTitle
        : category === "active"
          ? table.activeTitle
          : table.funTitle,
    countLabel: table.countFmt(count),
  };
}

export interface OverlayCopyTable {
  readonly sectorShort: Readonly<Record<NeckSector, string>>;
  readonly strokeLabels: Readonly<Record<NeckStrokeId, string>>;
  readonly punchHitCombo: (combo: number) => string;
  readonly punchHitReps: (reps: number) => string;
  readonly repDoneToast: (reps: number) => string;
  readonly neckMiDoneToast: string;
  readonly neckStrokeToast: (label: string) => string;
  readonly neckSectorToast: (dir: string, count: number) => string;
  readonly neckCalibrating: string;
  readonly neckCentering: string;
  readonly neckFraming: string;
  readonly neckStepCount: (count: number) => string;
  readonly neckCenterPill: string;
  readonly neckCalibratePill: string;
  readonly shrugTargetReached: string;
  readonly shrugTargetHeight: string;
  readonly shrugReturnLine: string;
  readonly shrugRelaxLine: string;
  readonly reachHolding: string;
  readonly reachTargetLine: string;
  readonly squatBottomReached: string;
  readonly squatTargetLine: string;
  readonly squatStandBack: string;
  readonly squatStandLine: string;
  readonly chestStartClose: string;
  readonly chestClosePrompt: string;
  readonly chestOpenReached: string;
  readonly chestOpenPrompt: string;
  readonly sideBendReturn: string;
  readonly sideBendReached: string;
  readonly sideBendLeftArc: (deg: number, target: number) => string;
  readonly sideBendRightArc: (deg: number, target: number) => string;
  readonly sideBendRaiseRightArm: string;
  readonly sideBendRaiseLeftArm: string;
  readonly neckTiltKeepShoulders: string;
  readonly neckTiltReturn: string;
  readonly neckTiltReached: string;
  readonly neckTiltLeft: string;
  readonly neckTiltRight: string;
  readonly punchRaiseFists: string;
  readonly punchShowFist: string;
  readonly punchShowShoulders: string;
  readonly punchActivateBag: string;
  readonly punchRetract: string;
  readonly punchComboBadge: (combo: number) => string;
  readonly punchHitPrompt: string;
  readonly punchFreePunch: string;
  readonly airShotSwishToast: (reps: number, streak: number) => string;
  readonly airShotHoopLabel: string;
  readonly airShotReleaseLine: string;
  readonly airShotPocketLine: string;
  readonly ironShoulderToast: (reps: number, combo: number) => string;
  readonly ironShoulderPadUp: string;
  readonly ironShoulderPadRight: string;
  readonly ironShoulderWrongLeft: string;
  readonly kamehamehaToast: (reps: number) => string;
  readonly kamehamehaChargeOrb: string;
  readonly kamehamehaBlastNow: string;
  readonly ultramanToast: (reps: number) => string;
  readonly ultramanSpreadCue: string;
  readonly ultramanCrossCue: string;
  readonly stepLabels: Readonly<{
    shrug: readonly [string, string, string];
    reach: readonly [string, string, string];
    chest: readonly [string, string, string];
    sideBend: readonly [string, string, string];
    neckTilt: readonly [string, string, string];
    punch: readonly [string, string, string];
    squat: readonly [string, string, string];
    airShot: readonly [string, string, string];
    ironShoulder: readonly [string, string, string];
    kamehameha: readonly [string, string, string];
    ultraman: readonly [string, string, string];
  }>;
  readonly badge: Readonly<{
    relaxArms: string;
    keepHead: string;
    adjustFrame: string;
    calibrating: string;
    shrugUp: string;
    relaxDown: string;
    holdReached: string;
    getReady: string;
    holdTop: string;
    lowerSlow: string;
    reachUp: string;
    liftChestArms: string;
    chestStart: string;
    chestClose: string;
    chestOpenReached: string;
    chestOpenW: string;
    showUpper: string;
    sitCalibrate: string;
    returnSwitch: string;
    holdStretch: string;
    raiseOuterArm: string;
    bendLeft: string;
    bendRight: string;
    showHeadShoulders: string;
    tiltLeft: string;
    tiltRight: string;
    showKnees: string;
    showSquatBody: string;
    standCalibrate: string;
    squatBottom: string;
    standUp: string;
    squatDown: string;
    airShotLoad: string;
    airShotShoot: string;
    airShotFollow: string;
    airShotReload: string;
    ironShoulderUp: string;
    ironShoulderRight: string;
    ironShoulderWrongSide: string;
    kamehamehaCharge: string;
    kamehamehaCharging: string;
    kamehamehaBlast: string;
    kamehamehaFired: string;
    ultramanSpread: string;
    ultramanCharging: string;
    ultramanCross: string;
    ultramanFired: string;
  }>;
  readonly meter: Readonly<{
    calibrating: (pct: number) => string;
    chestClose: (pct: number) => string;
    activateBag: (pct: number) => string;
    alignBox: string;
    punchComboReps: (combo: number, reps: number, target: number) => string;
    punchEitherReps: (reps: number, target: number) => string;
    standReturn: string;
    chestReturn: string;
    returnSwitch: string;
    baselineReturn: string;
    holdPct: (pct: number) => string;
    poseReached: string;
    chestOpenPct: (pct: number) => string;
    sideBendDeg: (deg: number, target: number) => string;
    neckTiltDeg: (deg: number, target: number) => string;
    progressPct: (pct: number) => string;
    airShotLoadPct: (pct: number) => string;
    airShotStreakReps: (streak: number, reps: number, target: number) => string;
    airShotReps: (reps: number, target: number) => string;
    ironShoulderComboReps: (combo: number, reps: number, target: number) => string;
    ironShoulderReps: (reps: number, target: number) => string;
    chargePct: (pct: number) => string;
    fireReady: string;
    crossPct: (pct: number) => string;
  }>;
  readonly alignSquatFrame: string;
  readonly alignUpperFrame: string;
}

export const OVERLAY_COPY: Readonly<Record<Locale, OverlayCopyTable>> = {
  zh: {
    sectorShort: {
      L: "左",
      R: "右",
      U: "上",
      D: "下",
      UL: "左上",
      UR: "右上",
      DL: "左下",
      DR: "右下",
    },
    strokeLabels: { heng: "横", shu: "竖", pie: "撇", na: "捺" },
    punchHitCombo: (combo) => `重拳命中 +1 · COMBO x${combo}`,
    punchHitReps: (reps) => `重拳命中 x${reps} !`,
    repDoneToast: (reps) => `完成第 ${reps} 次 ✓`,
    neckMiDoneToast: "完成一个「米」!",
    neckStrokeToast: (label) => `已识别「${label}」✓`,
    neckSectorToast: (dir, count) => `已识别「${dir}」(${count}/8)`,
    neckCalibrating: "校准中",
    neckCentering: "回正中",
    neckFraming: "待入镜",
    neckStepCount: (count) => `${count}/8 步`,
    neckCenterPill: "回正",
    neckCalibratePill: "校准",
    shrugTargetReached: "目标线 ✓",
    shrugTargetHeight: "目标高度",
    shrugReturnLine: "落回此线",
    shrugRelaxLine: "放松线",
    reachHolding: "举手到位 ✓",
    reachTargetLine: "双腕举过此线",
    squatBottomReached: "蹲底到位 ✓",
    squatTargetLine: "目标深蹲线",
    squatStandBack: "站回此线",
    squatStandLine: "站直线",
    chestStartClose: "双手合拢起手",
    chestClosePrompt: "收拢回胸前",
    chestOpenReached: "扩胸到位 ✓",
    chestOpenPrompt: "向外扩胸",
    sideBendReturn: "回正换边",
    sideBendReached: "拉伸到位 ✓",
    sideBendLeftArc: (deg, target) => `← 向左侧弯 ${deg}°/${target}°`,
    sideBendRightArc: (deg, target) => `向右侧弯 → ${deg}°/${target}°`,
    sideBendRaiseRightArm: "↑ 举起右手臂",
    sideBendRaiseLeftArm: "↑ 举起左手臂",
    neckTiltKeepShoulders: "双肩放平",
    neckTiltReturn: "回正换边",
    neckTiltReached: "拉伸到位 ✓",
    neckTiltLeft: "向左歪头",
    neckTiltRight: "向右歪头",
    punchRaiseFists: "抬高拳头",
    punchShowFist: "举拳入镜",
    punchShowShoulders: "露出双肩",
    punchActivateBag: "激活沙袋",
    punchRetract: "拉回再打",
    punchComboBadge: (combo) => `连击 x${combo}`,
    punchHitPrompt: "出拳击打",
    punchFreePunch: "自由出拳",
    airShotSwishToast: (reps, streak) =>
      streak >= 2 ? `空心入网 +1 · ${streak} 连中!` : `空心入网 x${reps} !`,
    airShotHoopLabel: "空心入网",
    airShotReleaseLine: "出手高度线",
    airShotPocketLine: "胸前接球区",
    ironShoulderToast: (reps, combo) =>
      combo >= 2 ? `铁山靠 +1 · 两年半 x${combo}` : `铁山靠命中 x${reps} !`,
    ironShoulderPadUp: "↑ 往上顶",
    ironShoulderPadRight: "→ 往右顶",
    ironShoulderWrongLeft: "反了！往右顶 →",
    kamehamehaToast: (reps) => `龟派气功发射 x${reps} !`,
    kamehamehaChargeOrb: "蓄力中...",
    kamehamehaBlastNow: "推出发射!",
    ultramanToast: (reps) => `斯派修姆光线 x${reps} !`,
    ultramanSpreadCue: "← 张臂充能 →",
    ultramanCrossCue: "比「十」字发射",
    stepLabels: {
      shrug: ["1 耸起", "2 停顿", "3 落下"],
      reach: ["1 举过耳", "2 停 1 秒", "3 放下"],
      chest: ["胸前合拢", "W 字扩胸", "收拢回位"],
      sideBend: ["举臂就绪", "侧弯保持", "回正换边"],
      neckTilt: ["头肩回正", "侧歪保持", "回正换边"],
      punch: ["抬拳就绪", "击打沙袋", "拉回连击"],
      squat: ["1 下蹲", "2 蹲底", "3 站直"],
      airShot: ["胸前抱球", "举手压腕", "收手再投"],
      ironShoulder: ["基准校准", "往上顶肩", "往右顶 +1"],
      kamehameha: ["身侧蓄力", "蓄满气弹", "猛推发射"],
      ultraman: ["张臂充能", "比十字手", "光线发射"],
    },
    badge: {
      relaxArms: "放下手臂",
      keepHead: "保持头正",
      adjustFrame: "调整机位",
      calibrating: "校准中",
      shrugUp: "向上耸肩",
      relaxDown: "放松落下",
      holdReached: "保持到位 ✓",
      getReady: "准备起手",
      holdTop: "顶峰保持 ✓",
      lowerSlow: "慢慢放下",
      reachUp: "举过头顶",
      liftChestArms: "抬臂至胸前",
      chestStart: "胸前起手",
      chestClose: "收拢回位",
      chestOpenReached: "扩胸到位 ✓",
      chestOpenW: "W 字扩胸",
      showUpper: "露出头肩臂",
      sitCalibrate: "坐正校准",
      returnSwitch: "回正换边",
      holdStretch: "保持拉伸",
      raiseOuterArm: "先举外侧臂",
      bendLeft: "向左侧弯",
      bendRight: "向右侧弯",
      showHeadShoulders: "露出头与肩",
      tiltLeft: "向左歪头",
      tiltRight: "向右歪头",
      showKnees: "露出膝盖",
      showSquatBody: "露出肩髋膝",
      standCalibrate: "站直校准",
      squatBottom: "蹲底到位 ✓",
      standUp: "起身站直",
      squatDown: "屈髋下蹲",
      airShotLoad: "胸前抱球",
      airShotShoot: "举手跳投",
      airShotFollow: "压腕入网 ✓",
      airShotReload: "收手接球",
      ironShoulderUp: "肩膀往上顶",
      ironShoulderRight: "顺势往右顶",
      ironShoulderWrongSide: "往右顶！",
      kamehamehaCharge: "身侧合手",
      kamehamehaCharging: "气弹蓄力",
      kamehamehaBlast: "猛推发射!",
      kamehamehaFired: "气功发射 ✓",
      ultramanSpread: "张臂充能",
      ultramanCharging: "计时器充能",
      ultramanCross: "比十字发射",
      ultramanFired: "光线发射 ✓",
    },
    meter: {
      calibrating: (pct) => `校准 ${pct}%`,
      chestClose: (pct) => `合拢起手 ${pct}%`,
      activateBag: (pct) => `激活沙袋 ${pct}%`,
      alignBox: "先对齐参考框",
      punchComboReps: (combo, reps, target) => `连击 x${combo} · ${reps}/${target}拳`,
      punchEitherReps: (reps, target) => `左右均可 · ${reps}/${target}拳`,
      standReturn: "站直回位 +1",
      chestReturn: "收拢回位",
      returnSwitch: "回正换边",
      baselineReturn: "落回基线 +1",
      holdPct: (pct) => `保持住 ${pct}%`,
      poseReached: "动作到位 ✓",
      chestOpenPct: (pct) => `扩胸幅度 ${pct}%`,
      sideBendDeg: (deg, target) => `侧弯 ${deg}° / ${target}°`,
      neckTiltDeg: (deg, target) => `歪头 ${deg}° / ${target}°`,
      progressPct: (pct) => `进度 ${pct}%`,
      airShotLoadPct: (pct) => `抱球就绪 ${pct}%`,
      airShotStreakReps: (streak, reps, target) => `${streak}连中 · ${reps}/${target}球`,
      airShotReps: (reps, target) => `压腕出手 · ${reps}/${target}球`,
      ironShoulderComboReps: (combo, reps, target) => `连靠 x${combo} · ${reps}/${target}靠`,
      ironShoulderReps: (reps, target) => `上顶右靠 · ${reps}/${target}靠`,
      chargePct: (pct) => `蓄力 ${pct}%`,
      fireReady: "能量满格 · 发射!",
      crossPct: (pct) => `十字对准 ${pct}%`,
    },
    alignSquatFrame: "请退后让肩、髋、膝进入参考框",
    alignUpperFrame: "请将头肩对准参考框",
  },
  en: {
    sectorShort: {
      L: "L",
      R: "R",
      U: "U",
      D: "D",
      UL: "UL",
      UR: "UR",
      DL: "DL",
      DR: "DR",
    },
    strokeLabels: { heng: "H", shu: "V", pie: "/", na: "\\" },
    punchHitCombo: (combo) => `HIT +1 · COMBO x${combo}`,
    punchHitReps: (reps) => `PUNCH HIT x${reps}!`,
    repDoneToast: (reps) => `Rep #${reps} ✓`,
    neckMiDoneToast: 'Completed 1 "Mi"!',
    neckStrokeToast: (label) => `Stroke ${label} ✓`,
    neckSectorToast: (dir, count) => `${dir} (${count}/8)`,
    neckCalibrating: "Calib.",
    neckCentering: "Center",
    neckFraming: "Frame",
    neckStepCount: (count) => `${count}/8`,
    neckCenterPill: "Center",
    neckCalibratePill: "Hold",
    shrugTargetReached: "Target ✓",
    shrugTargetHeight: "Target",
    shrugReturnLine: "Lower here",
    shrugRelaxLine: "Baseline",
    reachHolding: "Hold ✓",
    reachTargetLine: "Wrists above line",
    squatBottomReached: "Depth ✓",
    squatTargetLine: "Squat line",
    squatStandBack: "Stand here",
    squatStandLine: "Stand line",
    chestStartClose: "Hands together",
    chestClosePrompt: "Bring in",
    chestOpenReached: "Open ✓",
    chestOpenPrompt: "Open wide",
    sideBendReturn: "Center",
    sideBendReached: "Stretch ✓",
    sideBendLeftArc: (deg, target) => `← Bend L ${deg}°/${target}°`,
    sideBendRightArc: (deg, target) => `Bend R → ${deg}°/${target}°`,
    sideBendRaiseRightArm: "↑ Raise R Arm",
    sideBendRaiseLeftArm: "↑ Raise L Arm",
    neckTiltKeepShoulders: "Level shoulders",
    neckTiltReturn: "Center",
    neckTiltReached: "Tilt ✓",
    neckTiltLeft: "Tilt Left",
    neckTiltRight: "Tilt Right",
    punchRaiseFists: "Raise fists",
    punchShowFist: "Show fist",
    punchShowShoulders: "Show shoulders",
    punchActivateBag: "Activate bag",
    punchRetract: "Pull back",
    punchComboBadge: (combo) => `COMBO x${combo}`,
    punchHitPrompt: "Punch bag",
    punchFreePunch: "Free Punch",
    airShotSwishToast: (reps, streak) =>
      streak >= 2 ? `SWISH! +1 · ${streak} STREAK!` : `SWISH! #${reps}`,
    airShotHoopLabel: "SWISH",
    airShotReleaseLine: "Release line",
    airShotPocketLine: "Shot pocket",
    ironShoulderToast: (reps, combo) =>
      combo >= 2 ? `BOOM! +1 · COMBO x${combo}` : `SHOULDER HIT x${reps}!`,
    ironShoulderPadUp: "↑ POP UP",
    ironShoulderPadRight: "→ STRIKE RIGHT",
    ironShoulderWrongLeft: "Wrong way! Strike RIGHT →",
    kamehamehaToast: (reps) => `KAMEHAMEHA x${reps}!`,
    kamehamehaChargeOrb: "Charging...",
    kamehamehaBlastNow: "FIRE!",
    ultramanToast: (reps) => `SPACIUM BEAM x${reps}!`,
    ultramanSpreadCue: "← SPREAD WIDE →",
    ultramanCrossCue: "MAKE '+' CROSS",
    stepLabels: {
      shrug: ["1 Lift", "2 Hold", "3 Drop"],
      reach: ["1 Raise", "2 Hold 1s", "3 Lower"],
      chest: ["1 Close", "2 Open W", "3 Return"],
      sideBend: ["1 Raise", "2 Bend", "3 Switch"],
      neckTilt: ["1 Level", "2 Tilt", "3 Switch"],
      punch: ["1 Guard", "2 Hit", "3 Combo"],
      squat: ["1 Down", "2 Depth", "3 Stand"],
      airShot: ["1 Load", "2 Shoot", "3 Reload"],
      ironShoulder: ["1 Calib", "2 Pop Up", "3 Hit Right"],
      kamehameha: ["1 Cup", "2 Charge", "3 Blast"],
      ultraman: ["1 Spread", "2 Cross +", "3 Fire"],
    },
    badge: {
      relaxArms: "Relax arms",
      keepHead: "Keep head",
      adjustFrame: "Reframe",
      calibrating: "Calibrating",
      shrugUp: "Shrug Up",
      relaxDown: "Lower Down",
      holdReached: "Hold ✓",
      getReady: "Get Ready",
      holdTop: "Hold Top ✓",
      lowerSlow: "Lower",
      reachUp: "Reach Up",
      liftChestArms: "Lift Arms",
      chestStart: "Hands In",
      chestClose: "Bring In",
      chestOpenReached: "Open ✓",
      chestOpenW: "Open W",
      showUpper: "Show Upper",
      sitCalibrate: "Calibrate",
      returnSwitch: "Center",
      holdStretch: "Hold",
      raiseOuterArm: "Raise Arm",
      bendLeft: "Bend Left",
      bendRight: "Bend Right",
      showHeadShoulders: "Head & Shld",
      tiltLeft: "Tilt Left",
      tiltRight: "Tilt Right",
      showKnees: "Show Knees",
      showSquatBody: "Full Frame",
      standCalibrate: "Calibrate",
      squatBottom: "Depth ✓",
      standUp: "Stand Up",
      squatDown: "Squat Down",
      airShotLoad: "Load Ball",
      airShotShoot: "Jump Shot",
      airShotFollow: "Swish ✓",
      airShotReload: "Reload",
      ironShoulderUp: "Pop Up ↑",
      ironShoulderRight: "Strike Right →",
      ironShoulderWrongSide: "Go Right →",
      kamehamehaCharge: "Cup Hands",
      kamehamehaCharging: "Charging",
      kamehamehaBlast: "FIRE NOW!",
      kamehamehaFired: "Blasted ✓",
      ultramanSpread: "Spread Arms",
      ultramanCharging: "Charging",
      ultramanCross: "Cross '+'",
      ultramanFired: "Beam Fired ✓",
    },
    meter: {
      calibrating: (pct) => `Calib ${pct}%`,
      chestClose: (pct) => `Ready ${pct}%`,
      activateBag: (pct) => `Bag ${pct}%`,
      alignBox: "Align to frame",
      punchComboReps: (combo, reps, target) => `Combo x${combo} · ${reps}/${target}`,
      punchEitherReps: (reps, target) => `Any hand · ${reps}/${target}`,
      standReturn: "Stand +1",
      chestReturn: "Close +1",
      returnSwitch: "Center +1",
      baselineReturn: "Lower +1",
      holdPct: (pct) => `Hold ${pct}%`,
      poseReached: "Reached ✓",
      chestOpenPct: (pct) => `Open ${pct}%`,
      sideBendDeg: (deg, target) => `Bend ${deg}°/${target}°`,
      neckTiltDeg: (deg, target) => `Tilt ${deg}°/${target}°`,
      progressPct: (pct) => `Progress ${pct}%`,
      airShotLoadPct: (pct) => `Load ${pct}%`,
      airShotStreakReps: (streak, reps, target) => `Streak ${streak} · ${reps}/${target}`,
      airShotReps: (reps, target) => `Shoot · ${reps}/${target}`,
      ironShoulderComboReps: (combo, reps, target) => `Combo x${combo} · ${reps}/${target}`,
      ironShoulderReps: (reps, target) => `Up & Right · ${reps}/${target}`,
      chargePct: (pct) => `Charge ${pct}%`,
      fireReady: "Charged · FIRE!",
      crossPct: (pct) => `Cross ${pct}%`,
    },
    alignSquatFrame: "Step back so shoulders, hips & knees fit inside frame",
    alignUpperFrame: "Align head & shoulders inside frame",
  },
  ja: {
    sectorShort: {
      L: "左",
      R: "右",
      U: "上",
      D: "下",
      UL: "左上",
      UR: "右上",
      DL: "左下",
      DR: "右下",
    },
    strokeLabels: { heng: "横", shu: "縦", pie: "払", na: "捺" },
    punchHitCombo: (combo) => `ヒット +1 · COMBO x${combo}`,
    punchHitReps: (reps) => `ヒット x${reps}!`,
    repDoneToast: (reps) => `${reps} 回目完了 ✓`,
    neckMiDoneToast: "「米」1 回完了!",
    neckStrokeToast: (label) => `「${label}」認識 ✓`,
    neckSectorToast: (dir, count) => `「${dir}」(${count}/8)`,
    neckCalibrating: "校正中",
    neckCentering: "中央へ",
    neckFraming: "位置調整",
    neckStepCount: (count) => `${count}/8 歩`,
    neckCenterPill: "中央",
    neckCalibratePill: "校正",
    shrugTargetReached: "到達 ✓",
    shrugTargetHeight: "目標ライン",
    shrugReturnLine: "ここまで下ろす",
    shrugRelaxLine: "基準ライン",
    reachHolding: "到達 ✓",
    reachTargetLine: "手首をここより上へ",
    squatBottomReached: "到達 ✓",
    squatTargetLine: "目標ライン",
    squatStandBack: "ここまで立つ",
    squatStandLine: "直立ライン",
    chestStartClose: "胸前で合掌",
    chestClosePrompt: "胸前へ戻す",
    chestOpenReached: "胸開き ✓",
    chestOpenPrompt: "外へ開く",
    sideBendReturn: "中央へ戻す",
    sideBendReached: "伸び ✓",
    sideBendLeftArc: (deg, target) => `← 左へ倒す ${deg}°/${target}°`,
    sideBendRightArc: (deg, target) => `右へ倒す → ${deg}°/${target}°`,
    sideBendRaiseRightArm: "↑ 右腕を上げる",
    sideBendRaiseLeftArm: "↑ 左腕を上げる",
    neckTiltKeepShoulders: "肩は水平",
    neckTiltReturn: "中央へ戻す",
    neckTiltReached: "伸び ✓",
    neckTiltLeft: "左へ傾ける",
    neckTiltRight: "右へ傾ける",
    punchRaiseFists: "拳を上げる",
    punchShowFist: "拳を映す",
    punchShowShoulders: "両肩を映す",
    punchActivateBag: "バッグ起動",
    punchRetract: "引いて連打",
    punchComboBadge: (combo) => `連打 x${combo}`,
    punchHitPrompt: "パンチ！",
    punchFreePunch: "自由連打",
    airShotSwishToast: (reps, streak) =>
      streak >= 2 ? `スウィッシュ! +1 · ${streak} 連続!` : `シュート成功 x${reps}!`,
    airShotHoopLabel: "スウィッシュ",
    airShotReleaseLine: "リリース線",
    airShotPocketLine: "構え位置",
    ironShoulderToast: (reps, combo) =>
      combo >= 2 ? `鉄山靠 +1 · 連撃 x${combo}` : `鉄山靠ヒット x${reps}!`,
    ironShoulderPadUp: "↑ 上へトップ",
    ironShoulderPadRight: "→ 右へ鉄山靠",
    ironShoulderWrongLeft: "逆方向！右へ →",
    kamehamehaToast: (reps) => `かめはめ波 x${reps}!`,
    kamehamehaChargeOrb: "チャージ中...",
    kamehamehaBlastNow: "発射！",
    ultramanToast: (reps) => `スペシウム光線 x${reps}!`,
    ultramanSpreadCue: "← 腕を広げる →",
    ultramanCrossCue: "「十」字で発射",
    stepLabels: {
      shrug: ["1 すくめ", "2 キープ", "3 下ろす"],
      reach: ["1 挙手", "2 1秒維持", "3 下ろす"],
      chest: ["胸前構え", "W 字開く", "戻す"],
      sideBend: ["腕上げ", "体側倒す", "戻し切替"],
      neckTilt: ["肩水平", "首傾げる", "戻し切替"],
      punch: ["構える", "打つ", "引いて連打"],
      squat: ["1 しゃがむ", "2 ボトム", "3 立つ"],
      airShot: ["胸前構え", "頭上リリース", "戻し構え"],
      ironShoulder: ["基準校正", "上へトップ", "右へ +1"],
      kamehameha: ["横で構え", "気弾満タン", "一気に発射"],
      ultraman: ["腕広げ充電", "十字ポーズ", "光線発射"],
    },
    badge: {
      relaxArms: "腕を下ろす",
      keepHead: "頭を固定",
      adjustFrame: "位置調整",
      calibrating: "校正中",
      shrugUp: "肩を上げる",
      relaxDown: "下ろす",
      holdReached: "キープ ✓",
      getReady: "準備",
      holdTop: "トップ維持 ✓",
      lowerSlow: "下ろす",
      reachUp: "頭上へ",
      liftChestArms: "胸高へ",
      chestStart: "胸前構え",
      chestClose: "胸前へ戻す",
      chestOpenReached: "胸開き ✓",
      chestOpenW: "W 字開く",
      showUpper: "頭肩腕を映す",
      sitCalibrate: "座って校正",
      returnSwitch: "戻し切替",
      holdStretch: "キープ",
      raiseOuterArm: "腕を上げる",
      bendLeft: "左へ倒す",
      bendRight: "右へ倒す",
      showHeadShoulders: "頭と肩を映す",
      tiltLeft: "左へ傾ける",
      tiltRight: "右へ傾ける",
      showKnees: "膝を映す",
      showSquatBody: "肩腰膝を映す",
      standCalibrate: "立って校正",
      squatBottom: "ボトム ✓",
      standUp: "立ち上がる",
      squatDown: "しゃがむ",
      airShotLoad: "ボール構え",
      airShotShoot: "シュート！",
      airShotFollow: "スウィッシュ ✓",
      airShotReload: "胸前へ戻す",
      ironShoulderUp: "肩を上へ ↑",
      ironShoulderRight: "右へ鉄山靠 →",
      ironShoulderWrongSide: "右方向へ →",
      kamehamehaCharge: "横で構え",
      kamehamehaCharging: "気弾チャージ",
      kamehamehaBlast: "今だ発射!",
      kamehamehaFired: "発射完了 ✓",
      ultramanSpread: "腕を広げる",
      ultramanCharging: "タイマー充電",
      ultramanCross: "十字で発射",
      ultramanFired: "光線発射 ✓",
    },
    meter: {
      calibrating: (pct) => `校正 ${pct}%`,
      chestClose: (pct) => `構え ${pct}%`,
      activateBag: (pct) => `起動 ${pct}%`,
      alignBox: "枠に合わせてください",
      punchComboReps: (combo, reps, target) => `連打 x${combo} · ${reps}/${target}`,
      punchEitherReps: (reps, target) => `左右自由 · ${reps}/${target}`,
      standReturn: "立ち上がり +1",
      chestReturn: "戻して +1",
      returnSwitch: "戻し切替",
      baselineReturn: "下ろして +1",
      holdPct: (pct) => `キープ ${pct}%`,
      poseReached: "到達 ✓",
      chestOpenPct: (pct) => `開き ${pct}%`,
      sideBendDeg: (deg, target) => `体側 ${deg}°/${target}°`,
      neckTiltDeg: (deg, target) => `傾き ${deg}°/${target}°`,
      progressPct: (pct) => `進捗 ${pct}%`,
      airShotLoadPct: (pct) => `構え ${pct}%`,
      airShotStreakReps: (streak, reps, target) => `${streak}連続 · ${reps}/${target}`,
      airShotReps: (reps, target) => `シュート · ${reps}/${target}`,
      ironShoulderComboReps: (combo, reps, target) => `連撃 x${combo} · ${reps}/${target}`,
      ironShoulderReps: (reps, target) => `上→右リズム · ${reps}/${target}`,
      chargePct: (pct) => `チャージ ${pct}%`,
      fireReady: "満タン · 発射!",
      crossPct: (pct) => `十字 ${pct}%`,
    },
    alignSquatFrame: "少し下がって肩・腰・膝を枠内に合わせてください",
    alignUpperFrame: "頭と肩を枠内に合わせてください",
  },
  ko: {
    sectorShort: {
      L: "좌",
      R: "우",
      U: "상",
      D: "하",
      UL: "좌상",
      UR: "우상",
      DL: "좌하",
      DR: "우하",
    },
    strokeLabels: { heng: "가로", shu: "세로", pie: "좌사", na: "우사" },
    punchHitCombo: (combo) => `명중 +1 · COMBO x${combo}`,
    punchHitReps: (reps) => `펀치 명중 x${reps}!`,
    repDoneToast: (reps) => `${reps}회 완료 ✓`,
    neckMiDoneToast: '"米" 1회 완료!',
    neckStrokeToast: (label) => `"${label}" 인식 ✓`,
    neckSectorToast: (dir, count) => `"${dir}" (${count}/8)`,
    neckCalibrating: "보정 중",
    neckCentering: "중앙 복귀",
    neckFraming: "위치 조정",
    neckStepCount: (count) => `${count}/8`,
    neckCenterPill: "중앙",
    neckCalibratePill: "보정",
    shrugTargetReached: "목표 ✓",
    shrugTargetHeight: "목표선",
    shrugReturnLine: "이 선까지 내림",
    shrugRelaxLine: "기준선",
    reachHolding: "도달 ✓",
    reachTargetLine: "손목을 이 선 위로",
    squatBottomReached: "깊이 ✓",
    squatTargetLine: "스쿼트 목표선",
    squatStandBack: "여기까지 일어섬",
    squatStandLine: "기립선",
    chestStartClose: "가슴 앞 모으기",
    chestClosePrompt: "가슴 앞 복귀",
    chestOpenReached: "열기 ✓",
    chestOpenPrompt: "옆으로 펼치기",
    sideBendReturn: "중앙 복귀",
    sideBendReached: "스트레칭 ✓",
    sideBendLeftArc: (deg, target) => `← 왼쪽 기울임 ${deg}°/${target}°`,
    sideBendRightArc: (deg, target) => `오른쪽 기울임 → ${deg}°/${target}°`,
    sideBendRaiseRightArm: "↑ 오른팔 들기",
    sideBendRaiseLeftArm: "↑ 왼팔 들기",
    neckTiltKeepShoulders: "어깨 수평",
    neckTiltReturn: "중앙 복귀",
    neckTiltReached: "스트레칭 ✓",
    neckTiltLeft: "왼쪽 기울임",
    neckTiltRight: "오른쪽 기울임",
    punchRaiseFists: "주먹 올리기",
    punchShowFist: "주먹 보이기",
    punchShowShoulders: "어깨 보이기",
    punchActivateBag: "샌드백 켜기",
    punchRetract: "당겨서 연타",
    punchComboBadge: (combo) => `콤보 x${combo}`,
    punchHitPrompt: "펀치 타격",
    punchFreePunch: "자유 펀치",
    airShotSwishToast: (reps, streak) =>
      streak >= 2 ? `클린 슛 +1 · ${streak}연속!` : `클린 슛 x${reps}!`,
    airShotHoopLabel: "클린 슛",
    airShotReleaseLine: "릴리스선",
    airShotPocketLine: "슛 준비선",
    ironShoulderToast: (reps, combo) =>
      combo >= 2 ? `철산고 +1 · 콤보 x${combo}` : `철산고 명중 x${reps}!`,
    ironShoulderPadUp: "↑ 위로 톡",
    ironShoulderPadRight: "→ 오른쪽 철산고",
    ironShoulderWrongLeft: "반대! 오른쪽으로 →",
    kamehamehaToast: (reps) => `에네르기파 x${reps}!`,
    kamehamehaChargeOrb: "충전 중...",
    kamehamehaBlastNow: "발사!",
    ultramanToast: (reps) => `스페시움 광선 x${reps}!`,
    ultramanSpreadCue: "← 팔 펼치기 →",
    ultramanCrossCue: "'+' 십자 발사",
    stepLabels: {
      shrug: ["1 올리기", "2 멈춤", "3 내리기"],
      reach: ["1 만세", "2 1초유지", "3 내리기"],
      chest: ["앞 모으기", "W자 열기", "다시 모음"],
      sideBend: ["팔 들기", "옆 기울임", "중앙 전환"],
      neckTilt: ["어깨 수평", "목 기울임", "중앙 전환"],
      punch: ["가드", "타격", "회수 연타"],
      squat: ["1 앉기", "2 최저점", "3 일어서기"],
      airShot: ["공 잡기", "머리위 슛", "재장전"],
      ironShoulder: ["기준 보정", "위로 톡", "오른쪽 +1"],
      kamehameha: ["옆구리 충전", "에너지 만땅", "밀어 발사"],
      ultraman: ["팔 펼쳐 충전", "십자 포즈", "광선 발사"],
    },
    badge: {
      relaxArms: "팔 내리기",
      keepHead: "머리 고정",
      adjustFrame: "구도 조정",
      calibrating: "보정 중",
      shrugUp: "어깨 올림",
      relaxDown: "천천히 내림",
      holdReached: "유지 ✓",
      getReady: "준비",
      holdTop: "정점 유지 ✓",
      lowerSlow: "내리기",
      reachUp: "머리 위로",
      liftChestArms: "가슴 높이로",
      chestStart: "가슴 앞",
      chestClose: "모아 복귀",
      chestOpenReached: "열기 ✓",
      chestOpenW: "W자 열기",
      showUpper: "머리·어깨·팔",
      sitCalibrate: "앉아 보정",
      returnSwitch: "중앙 전환",
      holdStretch: "유지",
      raiseOuterArm: "바깥팔 들기",
      bendLeft: "왼쪽 기울임",
      bendRight: "오른쪽 기울임",
      showHeadShoulders: "머리·어깨",
      tiltLeft: "왼쪽 기울임",
      tiltRight: "오른쪽 기울임",
      showKnees: "무릎 보이기",
      showSquatBody: "어깨·골반·무릎",
      standCalibrate: "서서 보정",
      squatBottom: "최저점 ✓",
      standUp: "일어서기",
      squatDown: "앉기",
      airShotLoad: "공 잡기",
      airShotShoot: "점프슛!",
      airShotFollow: "클린 슛 ✓",
      airShotReload: "재장전",
      ironShoulderUp: "어깨 위로 ↑",
      ironShoulderRight: "오른쪽 타격 →",
      ironShoulderWrongSide: "오른쪽으로 →",
      kamehamehaCharge: "옆구리 모으기",
      kamehamehaCharging: "기 충전 중",
      kamehamehaBlast: "지금 발사!",
      kamehamehaFired: "발사 완료 ✓",
      ultramanSpread: "팔 활짝 열기",
      ultramanCharging: "타이머 충전",
      ultramanCross: "십자 포즈",
      ultramanFired: "광선 발사 ✓",
    },
    meter: {
      calibrating: (pct) => `보정 ${pct}%`,
      chestClose: (pct) => `준비 ${pct}%`,
      activateBag: (pct) => `활성화 ${pct}%`,
      alignBox: "프레임에 맞춰주세요",
      punchComboReps: (combo, reps, target) => `콤보 x${combo} · ${reps}/${target}`,
      punchEitherReps: (reps, target) => `양손 자유 · ${reps}/${target}`,
      standReturn: "일어서기 +1",
      chestReturn: "복귀 +1",
      returnSwitch: "중앙 전환",
      baselineReturn: "기준선 +1",
      holdPct: (pct) => `유지 ${pct}%`,
      poseReached: "도달 ✓",
      chestOpenPct: (pct) => `열기 ${pct}%`,
      sideBendDeg: (deg, target) => `기울임 ${deg}°/${target}°`,
      neckTiltDeg: (deg, target) => `목 기울임 ${deg}°/${target}°`,
      progressPct: (pct) => `진행 ${pct}%`,
      airShotLoadPct: (pct) => `준비 ${pct}%`,
      airShotStreakReps: (streak, reps, target) => `${streak}연속 · ${reps}/${target}`,
      airShotReps: (reps, target) => `슛 · ${reps}/${target}`,
      ironShoulderComboReps: (combo, reps, target) => `콤보 x${combo} · ${reps}/${target}`,
      ironShoulderReps: (reps, target) => `위→오른쪽 · ${reps}/${target}`,
      chargePct: (pct) => `충전 ${pct}%`,
      fireReady: "충전 완료 · 발사!",
      crossPct: (pct) => `십자 ${pct}%`,
    },
    alignSquatFrame: "뒤로 물러나 어깨·골반·무릎을 프레임에 맞춰주세요",
    alignUpperFrame: "머리와 어깨를 프레임에 맞춰주세요",
  },
};

export function getOverlayCopy(locale: Locale = getLocale()): OverlayCopyTable {
  return OVERLAY_COPY[locale] ?? OVERLAY_COPY.zh;
}
