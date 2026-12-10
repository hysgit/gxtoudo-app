import 'package:flutter_test/flutter_test.dart';
import 'package:gxtodo/appearance.dart';
import 'package:gxtodo/bill_editor.dart';
import 'package:gxtodo/bill_location.dart';
import 'package:gxtodo/controller.dart';
import 'package:gxtodo/domain.dart';
import 'package:gxtodo/home.dart';
import 'package:gxtodo/ledger.dart';
import 'package:gxtodo/ledger_page.dart';
import 'package:material_ui/material_ui.dart';

import 'memory_repository.dart';

void main() {
  testWidgets('账单的红绿排除标记各占固定位置', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 850));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final data = WorkspaceData();
    final bills = [
      for (final (index, (totals, stats)) in [
        (1, 1),
        (0, 1),
        (1, 0),
        (0, 0),
      ].indexed)
        data.save(Identity.guest, -1, Tables.bill, '$index', {
          'name': '账目 $index',
          'date': '2026-10-31',
          'type': index.isEven ? 'expense' : 'income',
          'amount': '400.00',
          'include_in_totals': totals,
          billPartyStatsField: stats,
        }),
    ];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              for (final bill in bills)
                BillTile(bill, key: ValueKey(bill.uid), onTap: () {}),
            ],
          ),
        ),
      ),
    );
    Finder slot(int index, String name) => find.descendant(
      of: find.byKey(ValueKey('$index')),
      matching: find.byKey(ValueKey(name)),
    );
    Finder marker(Finder parent) =>
        find.descendant(of: parent, matching: find.text('☑'));
    final total = slot(0, 'bill-total-slot'),
        party = slot(0, 'bill-party-slot');
    final left = tester.getTopLeft(total).dx,
        right = tester.getTopLeft(party).dx;
    expect(right, greaterThan(left));
    for (var i = 0; i < bills.length; i++) {
      final leftSlot = slot(i, 'bill-total-slot'),
          rightSlot = slot(i, 'bill-party-slot');
      expect(tester.getTopLeft(leftSlot).dx, left);
      expect(tester.getTopLeft(rightSlot).dx, right);
      expect(
        marker(leftSlot),
        i == 1 || i == 3 ? findsOneWidget : findsNothing,
      );
      expect(
        marker(rightSlot),
        i == 2 || i == 3 ? findsOneWidget : findsNothing,
      );
    }
    expect(
      tester.widget<Text>(marker(slot(3, 'bill-total-slot'))).style?.color,
      const Color(0xffb2493a),
    );
    expect(
      tester.widget<Text>(marker(slot(3, 'bill-party-slot'))).style?.color,
      const Color(0xff28754a),
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('信用卡账单按币种显示出入净额，点击明细可修改本期计入', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 850));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final repository = MemoryRepository();
    final controller = TodoController(repository);
    addTearDown(controller.dispose);
    await controller.initialize();
    await controller.mutate((data, who) {
      for (final (uid, date, currency, amount, type) in [
        ('上一期人民币', '2026-10-11', 'CNY', '8.00', 'expense'),
        ('本期消费', '2026-10-12', 'CNY', '12.30', 'expense'),
        ('本期订阅', '2026-11-11', 'USD', '21.79', 'expense'),
        ('下一期美元消费', '2026-11-12', 'USD', '70.00', 'expense'),
        ('下一期美元入账', '2026-11-13', 'USD', '70.00', 'income'),
        ('仅美元入账', '2026-12-12', 'USD', '10.00', 'income'),
      ]) {
        saveBill(
          data,
          who,
          -1,
          uid,
          {
            'name': uid,
            'date': date,
            'currency': currency,
            'amount': amount,
            'type': type,
            'channel': '支付宝',
            'party': '建设信用卡',
          },
          [],
          {},
        );
      }
      saveBill(
        data,
        who,
        -1,
        '上一期还款',
        {
          'name': '建设信用卡还款（上期）',
          'date': '2026-11-01',
          'type': 'expense',
          'amount': '2.30',
          'channel': '工行卡',
          'party': '工行卡',
        },
        [],
        {},
      );
    });
    final navigator = GlobalKey<NavigatorState>();
    await tester.pumpWidget(
      MaterialApp(
        navigatorKey: navigator,
        theme: todoTheme(),
        home: Scaffold(
          body: LedgerPage(
            controller,
            -1,
            now: DateTime(2026, 11, 28),
            onEdit: (bill) => navigator.currentState!.push(
              MaterialPageRoute<void>(
                builder: (_) => BillEditor(controller, -1, bill: bill),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('账单'));
    await tester.pumpAndSettle();
    expect(find.text('建设信用卡'), findsOneWidget);
    expect(find.text('设置账单日'), findsOneWidget);
    expect(find.text('USD 21.79'), findsNothing);
    await tester.tap(find.text('设置账单日'));
    await tester.pumpAndSettle();
    expect(
      find.widgetWithText(FilledButton, '保存').evaluate().single.widget,
      isA<FilledButton>().having((button) => button.onPressed, 'enabled', null),
    );
    await tester.tap(find.byType(DropdownButtonFormField<int>));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('12 日').last,
      160,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.tap(find.text('12 日').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(find.text('账单日 12 日'), findsOneWidget);
    expect(find.text('2026-10-12 至 2026-11-11'), findsOneWidget);
    final expense = find.widgetWithText(TextButton, '12.30 元');
    expect(expense, findsOneWidget);
    expect(find.widgetWithText(TextButton, 'USD 21.79'), findsOneWidget);
    await tester.tap(expense);
    await tester.pumpAndSettle();
    expect(find.text('建设信用卡 · 出账明细'), findsOneWidget);
    expect(find.text('本期消费'), findsOneWidget);
    expect(find.text('本期订阅'), findsNothing);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();

    final income = find.ancestor(
      of: find.text('0.00 元'),
      matching: find.byType(TextButton),
    );
    expect(income, findsOneWidget);
    await tester.tap(income);
    await tester.pumpAndSettle();
    expect(find.text('建设信用卡 · 入账明细'), findsOneWidget);
    expect(find.textContaining('未计入'), findsOneWidget);
    await tester.tap(find.text('建设信用卡还款（上期）'));
    await tester.pumpAndSettle();
    final optIn = find.widgetWithText(CheckboxListTile, '计入信用卡账单');
    await tester.ensureVisible(optIn);
    expect(tester.widget<CheckboxListTile>(optIn).value, isFalse);
    await tester.tap(optIn);
    await tester.pumpAndSettle();
    await tester.tap(find.text('保存').first);
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextButton, '2.30 元'), findsOneWidget);
    expect(find.text('10.00 元'), findsOneWidget);
    final saved = controller.data.get(-1, Tables.bill, '上一期还款')!;
    expect(saved.data[billCardStatementField], 1);
    expect(billIncluded(saved.data), isTrue);
    await tester.tap(find.byTooltip('上个账单月'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextButton, '8.00 元'), findsOneWidget);
    expect(find.text('美元'), findsNothing);
    expect(find.text('USD 0.00'), findsNothing);

    await tester.tap(find.byTooltip('下个账单月'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextButton, 'USD 21.79'), findsOneWidget);
    await tester.tap(find.byTooltip('下个账单月'));
    await tester.pumpAndSettle();
    expect(find.text('美元'), findsOneWidget);
    expect(find.widgetWithText(TextButton, 'USD 70.00'), findsNWidgets(2));
    expect(find.text('USD 0.00'), findsOneWidget);

    await tester.tap(find.byTooltip('下个账单月'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextButton, 'USD 10.00'), findsOneWidget);
    await tester.tap(find.text('本月'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('账单'));
    await tester.pumpAndSettle();
    expect(find.text('账单日 12 日'), findsOneWidget);
    expect(find.widgetWithText(TextButton, 'USD 21.79'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('新增途径立即保存并可在下一次创建和其他空间直接选择', (tester) async {
    final controller = TodoController(MemoryRepository());
    addTearDown(controller.dispose);
    await controller.initialize();
    await tester.pumpWidget(
      MaterialApp(
        theme: todoTheme(),
        home: BillEditor(
          controller,
          -1,
          locationLoader: () async => const BillLocation('测试地点', '30', '120'),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byTooltip('新增途径'));
    await tester.tap(find.byTooltip('新增途径'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, '名称'), '测试支付方式');
    await tester.tap(find.text('添加'));
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    final restored = await controller.repository.read(Identity.guest.scope);
    expect(billChoices(restored, 999, 'channel'), contains('测试支付方式'));
    expect(restored.list(-1, Tables.billOption).single.name, '测试支付方式');
  });

  testWidgets('底部显示任务、时间轴、AI、记账和便签', (tester) async {
    await tester.binding.setSurfaceSize(const Size(393, 852));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetDevicePixelRatio);
    tester.view.padding = const FakeViewPadding(top: 62);
    addTearDown(tester.view.resetPadding);
    final controller = TodoController(MemoryRepository());
    addTearDown(controller.dispose);
    await controller.initialize();
    await tester.pumpWidget(TodoApp(controller));
    await tester.pumpAndSettle();
    final bar = tester.widget<NavigationBar>(find.byType(NavigationBar));
    expect(
      bar.destinations.whereType<NavigationDestination>().map(
        (item) => item.label,
      ),
      ['任务', '时间轴', 'AI', '记账', '便签'],
    );
    expect(find.text('全部'), findsOneWidget);
    expect(tester.getSize(find.byType(AppBar)).height, 118);
    await tester.tap(find.text('记账'));
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byType(AppBar)).height, 106);
    expect(find.text('本月'), findsOneWidget);
    expect(find.text('已归档'), findsOneWidget);
    expect(find.text('项目'), findsNothing);
    expect(find.byTooltip('新建账单'), findsOneWidget);
    await tester.tap(find.text('AI'));
    await tester.pumpAndSettle();
    expect(find.text('登录后使用 AI'), findsOneWidget);
  });
  testWidgets('本月和归档均按收支方逐行显示支出和收入汇总', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 850));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final controller = TodoController(MemoryRepository());
    addTearDown(controller.dispose);
    await controller.initialize();
    await controller.mutate((data, who) {
      for (final date in ['2026-11-01', '2026-10-01', '2025-12-02']) {
        saveBill(
          data,
          who,
          -1,
          date,
          {
            'name': '账单 $date',
            'date': date,
            'type': 'expense',
            'amount': '0.10',
            'channel': '微信',
            'party': '微信余额',
          },
          [],
          {},
        );
      }
      for (final date in ['2026-11-01', '2026-10-01']) {
        for (final (type, amount, party) in [
          ('expense', '2.00', '微信余额'),
          ('income', '3.00', '微信余额'),
          ('expense', '4.00', '支付宝余额'),
          ('income', '7.50', '工行卡'),
        ]) {
          saveBill(
            data,
            who,
            -1,
            '$date-$type-$party',
            {
              'name': '单独统计',
              'date': date,
              'type': type,
              'amount': amount,
              'channel': '微信',
              'party': party,
              'include_in_totals': 0,
            },
            [],
            {},
          );
        }
      }
      saveBill(
        data,
        who,
        -1,
        'usd',
        {
          'name': '美元账单',
          'date': '2026-10-02',
          'type': 'expense',
          'amount': '2.50',
          'currency': 'USD',
          'channel': '支付宝',
          'party': '工行信用卡',
          billPartyStatsField: 0,
        },
        [],
        {},
      );
    });
    await tester.pumpWidget(
      MaterialApp(
        theme: todoTheme(),
        home: Scaffold(
          body: LedgerPage(
            controller,
            -1,
            onEdit: (_) {},
            now: DateTime(2026, 11, 20),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    void expectPartyTable() {
      final table = find.byType(Table);
      Finder cell(String value) =>
          find.descendant(of: table, matching: find.text(value));

      expect(tester.widget<Table>(table).children, hasLength(4));
      final partyHeader = tester.getCenter(cell('支出收入方'));
      final expenseHeader = tester.getCenter(cell('支出汇总'));
      final incomeHeader = tester.getCenter(cell('收入汇总'));
      expect(expenseHeader.dx, greaterThan(partyHeader.dx));
      expect(incomeHeader.dx, greaterThan(expenseHeader.dx));
      final expenseStyle = tester.widget<Text>(cell('支出汇总')).style;
      final incomeStyle = tester.widget<Text>(cell('收入汇总')).style;
      expect(expenseStyle?.color, isNot(incomeStyle?.color));

      final party = tester.getCenter(cell('微信余额'));
      final expense = tester.getCenter(cell('2.10 元'));
      final income = tester.getCenter(cell('3.00 元'));
      expect(expense.dy, party.dy);
      expect(income.dy, party.dy);
      expect(expense.dx, expenseHeader.dx);
      expect(income.dx, incomeHeader.dx);
      final missing = tester.getCenter(cell('—').first);
      final otherMissing = tester.getCenter(cell('—').last);
      expect(
        [missing.dy, otherMissing.dy],
        unorderedEquals([
          tester.getCenter(cell('支付宝余额')).dy,
          tester.getCenter(cell('工行卡')).dy,
        ]),
      );
      expect(cell('—'), findsNWidgets(2));
    }

    expect(find.textContaining('账单 2026-11-01'), findsOneWidget);
    expect(find.text('总支出 0.10 元'), findsOneWidget);
    expect(find.text('总收入 0.00 元'), findsOneWidget);
    expectPartyTable();
    expect(find.text('0.10 元'), findsOneWidget);
    await tester.tap(find.text('已归档'));
    await tester.pumpAndSettle();
    expect(find.text('2026 年'), findsOneWidget);
    expect(find.text('2025 年'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('ledger-month-2026-10')));
    await tester.pumpAndSettle();
    expect(find.textContaining('账单 2026-10-01'), findsOneWidget);
    expect(find.text('总支出 0.10 元'), findsOneWidget);
    expect(find.text('总收入 0.00 元'), findsOneWidget);
    expectPartyTable();
    expect(find.text('总支出 USD 2.50'), findsOneWidget);
    expect(find.text('工行信用卡'), findsNothing);
    expect(find.text('USD 2.50'), findsOneWidget);
    expect(find.textContaining('账单 2026-11-01'), findsNothing);
  });
  testWidgets('点汇总金额按收支方、类型和币种筛选，再点恢复全部', (tester) async {
    await tester.binding.setSurfaceSize(const Size(393, 900));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final controller = TodoController(MemoryRepository());
    addTearDown(controller.dispose);
    await controller.initialize();
    await controller.mutate((data, who) {
      for (final date in ['2026-11-01', '2026-10-01']) {
        for (final (name, type, party, currency, amount, inStats) in [
          ('已计入支出', 'expense', '微信余额', 'CNY', '8', 1),
          ('仅计分项', 'expense', '微信余额', 'CNY', '4', 1),
          ('不计分项', 'expense', '微信余额', 'CNY', '30', 0),
          ('已计入收入', 'income', '微信余额', 'CNY', '10', 1),
          ('另一收支方', 'expense', '工行卡', 'CNY', '6', 1),
          ('另一币种', 'expense', '微信余额', 'USD', '12', 1),
        ]) {
          saveBill(
            data,
            who,
            -1,
            '$date-$name',
            {
              'name': name,
              'date': date,
              'type': type,
              'party': party,
              'currency': currency,
              'amount': amount,
              'include_in_totals': name == '仅计分项' ? 0 : 1,
              billPartyStatsField: inStats,
            },
            [],
            {},
          );
        }
      }
    });
    await tester.pumpWidget(
      MaterialApp(
        theme: todoTheme(),
        home: Scaffold(
          body: LedgerPage(
            controller,
            -1,
            onEdit: (_) {},
            now: DateTime(2026, 11, 20),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    Finder amount(String value) =>
        find.descendant(of: find.byType(Table), matching: find.text(value));
    Iterable<String> billNames() => tester
        .widgetList<BillTile>(find.byType(BillTile))
        .map((tile) => tile.bill.name);
    Future<void> tapAmount(String value) async {
      await tester.tap(amount(value));
      await tester.pumpAndSettle();
    }

    expect(billNames(), hasLength(6));
    await tapAmount('12.00 元');
    expect(billNames(), unorderedEquals(['已计入支出', '仅计分项']));
    expect(find.text('总支出 44.00 元'), findsOneWidget);
    expect(amount('USD 12.00'), findsOneWidget);
    await tapAmount('12.00 元');
    expect(billNames(), hasLength(6));
    await tapAmount('10.00 元');
    expect(billNames(), ['已计入收入']);
    await tapAmount('USD 12.00');
    expect(billNames(), ['另一币种']);
    await tester.tap(find.text('已归档'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('ledger-month-2026-10')));
    await tester.pumpAndSettle();
    expect(billNames(), hasLength(6));
    await tapAmount('12.00 元');
    expect(billNames(), unorderedEquals(['已计入支出', '仅计分项']));
    await tapAmount('12.00 元');
    expect(billNames(), hasLength(6));
  });
  testWidgets('窄屏并排显示途径和收支方，微信自动选余额且可手动更改', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 700));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final controller = TodoController(MemoryRepository());
    addTearDown(controller.dispose);
    await controller.initialize();
    await tester.pumpWidget(
      MaterialApp(
        theme: todoTheme(),
        home: BillEditor(
          controller,
          -1,
          locationLoader: () async => const BillLocation('测试地点', '30', '120'),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final channel = find.widgetWithText(PopupMenuButton<String>, '途径');
    final party = find.widgetWithText(PopupMenuButton<String>, '支出方');
    expect(tester.getCenter(channel).dy, tester.getCenter(party).dy);
    expect(tester.getCenter(channel).dx, lessThan(tester.getCenter(party).dx));

    await tester.tap(channel);
    await tester.pumpAndSettle();
    final wechat = find.widgetWithText(PopupMenuItem<String>, '微信');
    expect(tester.getSize(wechat).height, 32);
    await tester.tap(wechat);
    await tester.pumpAndSettle();
    expect(
      find.descendant(of: party, matching: find.text('微信余额')),
      findsOneWidget,
    );

    await tester.tap(party);
    await tester.pumpAndSettle();
    final bank = find.widgetWithText(PopupMenuItem<String>, '工行卡');
    expect(tester.getSize(bank).height, 32);
    await tester.tap(bank);
    await tester.pumpAndSettle();
    expect(
      find.descendant(of: party, matching: find.text('工行卡')),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });
  testWidgets('窄屏账单默认人民币，选美元后精确金额和定位一同保存', (tester) async {
    await tester.binding.setSurfaceSize(const Size(360, 780));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final controller = TodoController(MemoryRepository());
    addTearDown(controller.dispose);
    await controller.initialize();
    await tester.pumpWidget(
      MaterialApp(
        theme: todoTheme(),
        home: BillEditor(
          controller,
          -1,
          locationLoader: () async =>
              const BillLocation('测试地点', '30.1', '120.2'),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text(billDate(DateTime.now())), findsOneWidget);
    expect(find.text('人民币'), findsOneWidget);
    expect(
      tester
          .widget<CheckboxListTile>(
            find.widgetWithText(CheckboxListTile, '计入支出统计'),
          )
          .value,
      isTrue,
    );
    await tester.tap(
      find.widgetWithText(DropdownButtonFormField<String>, '类型'),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('收入'));
    await tester.pumpAndSettle();
    final partyStats = find.widgetWithText(CheckboxListTile, '计入收入统计');
    expect(tester.widget<CheckboxListTile>(partyStats).value, isTrue);
    await tester.tap(partyStats);
    await tester.pumpAndSettle();
    expect(tester.widget<CheckboxListTile>(partyStats).value, isFalse);
    await tester.tap(find.text('人民币'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('美元').last);
    await tester.pumpAndSettle();
    await tester.enterText(
      find.widgetWithText(TextFormField, '金额'),
      '9007199254740993.01',
    );
    await tester.ensureVisible(find.widgetWithText(TextFormField, '事项'));
    await tester.enterText(find.widgetWithText(TextFormField, '事项'), '精确金额测试');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    final row = controller.data.list(-1, Tables.bill).single;
    expect(row.data['amount'], '9007199254740993.01');
    expect(row.data['currency'], 'USD');
    expect(row.data['location'], '测试地点');
    expect(row.data['latitude'], '30.1');
    expect(row.data['type'], 'income');
    expect(row.data['include_in_totals'], 1);
    expect(row.data[billPartyStatsField], 0);
    expect(row.pending, 1);
  });
}
