import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gxtodo/api.dart';
import 'package:gxtodo/controller.dart';
import 'package:gxtodo/domain.dart';
import 'package:gxtodo/home.dart';
import 'package:material_ui/material_ui.dart';

import 'memory_repository.dart';

void main() {
  late MemoryRepository repository;
  late TodoController controller;
  setUp(() async {
    repository = MemoryRepository();
    controller = TodoController(repository, automatic: false);
    await controller.initialize();
    controller.account = const Account(
      server: 'https://example.invalid',
      user: 1,
      login: 1,
      personal: 10,
      token: 'test',
      email: 'test@example.invalid',
      nickname: 'test',
    );
    await controller.mutate((data, identity) {
      data.spaces = const [
        Space(10, '个人空间', 1, 1),
        Space(20, '团队甲', 11, 1),
        Space(30, '团队乙', 11, 1),
      ];
      for (var i = 0; i < 24; i++) {
        data.save(identity, 10, Tables.task, 'task-$i', {'name': '任务 $i'});
      }
    });
    controller.team = 10;
  });
  tearDown(() => controller.dispose());

  Future<void> open(WidgetTester tester, {double scale = 1}) async {
    tester.view.physicalSize = const Size(375, 812);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MediaQuery(
        data: MediaQueryData(textScaler: TextScaler.linear(scale)),
        child: TodoApp(controller),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('任务'));
    await tester.pumpAndSettle();
  }

  testWidgets('侧边菜单直接打开桌面端扫码页，返回后回到任务', (tester) async {
    final messenger = tester.binding.defaultBinaryMessenger;
    final channels = {
      for (final type in ['method', 'event', 'deviceOrientation'])
        MethodChannel('dev.steenbakker.mobile_scanner/scanner/$type'),
    };
    for (final channel in channels) {
      messenger.setMockMethodCallHandler(
        channel,
        (call) async => switch (call.method) {
          'state' => 0,
          'request' => false,
          _ => null,
        },
      );
    }
    addTearDown(() {
      for (final channel in channels) {
        messenger.setMockMethodCallHandler(channel, null);
      }
    });

    await open(tester);
    final scaffold = tester.state<ScaffoldState>(find.byType(Scaffold));
    scaffold.openDrawer();
    await tester.pumpAndSettle();
    final shortcut = find.descendant(
      of: find.byType(Drawer),
      matching: find.text('扫码登录桌面端'),
    );
    await tester.tap(shortcut);
    await tester.pumpAndSettle();
    expect(find.text('扫描桌面登录码'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(scaffold.isDrawerOpen, isFalse);
    expect(find.text('任务'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('左右边缘按指定方向切空间并循环，切换时保留任务页', (tester) async {
    await open(tester);
    await tester.dragFrom(const Offset(2, 350), const Offset(150, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 20);
    expect(find.text('团队甲'), findsOneWidget);
    expect(find.text('没有符合条件的任务'), findsOneWidget);
    await tester.dragFrom(const Offset(373, 350), const Offset(-150, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 10);
    await tester.dragFrom(const Offset(373, 350), const Offset(-150, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 30);
    await tester.dragFrom(const Offset(2, 350), const Offset(150, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 10);
  });

  testWidgets('任务筛选在切换页面、回到前台、换空间和重启后保留', (tester) async {
    await open(tester);
    bool selected(String title) => tester
        .widget<ChoiceChip>(find.widgetWithText(ChoiceChip, title))
        .selected;

    expect(selected('全部'), isTrue);
    expect(find.text('任务 0'), findsOneWidget);
    await tester.tap(find.widgetWithText(ChoiceChip, '已完成'));
    await tester.pumpAndSettle();
    expect(find.text('任务 0'), findsNothing);

    await tester.tap(find.text('时间轴'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('任务'));
    await tester.pumpAndSettle();
    expect(selected('已完成'), isTrue);
    expect(find.text('任务 0'), findsNothing);

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(selected('已完成'), isTrue);

    await tester.tap(find.widgetWithText(ChoiceChip, '待完成'));
    await tester.pumpAndSettle();
    await tester.dragFrom(const Offset(2, 350), const Offset(150, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 20);
    expect(selected('待完成'), isTrue);

    tester.state<ScaffoldState>(find.byType(Scaffold)).openDrawer();
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ListTile, '个人空间'));
    await tester.pumpAndSettle();
    expect(controller.team, 10);
    expect(selected('待完成'), isTrue);

    await tester.tap(find.widgetWithText(ChoiceChip, '已完成'));
    await tester.pump();
    await tester.tap(find.widgetWithText(ChoiceChip, '未安排'));
    await tester.pumpAndSettle();
    expect(selected('未安排'), isTrue);
    expect(find.text('任务 0'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    final restarted = TodoController(repository, automatic: false);
    addTearDown(restarted.dispose);
    await restarted.initialize();
    await tester.pumpWidget(TodoApp(restarted));
    await tester.pumpAndSettle();
    expect(selected('未安排'), isTrue);
  });

  testWidgets('中间横滑、边缘短滑和外滑不切空间，边缘上下滑仍能滚动', (tester) async {
    await open(tester);
    await tester.dragFrom(const Offset(170, 350), const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 10);
    await tester.dragFrom(const Offset(2, 350), const Offset(15, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 10);
    await tester.dragFrom(const Offset(373, 350), const Offset(100, 0));
    await tester.pumpAndSettle();
    expect(controller.team, 10);
    final scroll = tester.state<ScrollableState>(find.byType(Scrollable).first);
    final before = scroll.position.pixels;
    await tester.dragFrom(const Offset(3, 500), const Offset(0, -220));
    await tester.pumpAndSettle();
    expect(controller.team, 10);
    expect(scroll.position.pixels, greaterThan(before));
  });

  testWidgets('平铺行高紧凑、无任务卡片外框，复选框仍可点击', (tester) async {
    await open(tester);
    expect(find.byType(Card), findsNothing);
    final first = find.byKey(const ValueKey('task-row-task-0'));
    expect(tester.getSize(first).height, lessThanOrEqualTo(56));
    expect(
      find.byWidgetPredicate(
        (widget) =>
            widget is Container &&
            widget.constraints?.maxWidth == 2 &&
            widget.constraints?.maxHeight == 20,
      ),
      findsNothing,
    );
    expect(
      tester.getSize(find.byType(Checkbox).first).height,
      greaterThanOrEqualTo(44),
    );
    expect(find.byTooltip('新建任务'), findsOneWidget);
    final scaffold = tester.state<ScaffoldState>(find.byType(Scaffold));
    scaffold.openDrawer();
    await tester.pumpAndSettle();
    expect(scaffold.isDrawerOpen, true);
    expect(find.text('我的空间'), findsOneWidget);
  });
}
