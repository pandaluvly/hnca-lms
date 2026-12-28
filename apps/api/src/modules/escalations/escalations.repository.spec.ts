import type { PrismaService } from "../../common/database/prisma.service";
import { EscalationsRepository } from "./escalations.repository";

describe("EscalationsRepository.countOpenTicketsForCohort", () => {
  it("uses the exact B15 frozen open-state set and cohort predicate", async () => {
    const count = jest.fn().mockResolvedValue(4);
    const repo = new EscalationsRepository({
      escalationTicket: { count },
    } as unknown as PrismaService);
    await expect(repo.countOpenTicketsForCohort(7n)).resolves.toBe(4);
    expect(count).toHaveBeenCalledWith({
      where: {
        cohortId: 7n,
        status: { in: ["open", "assigned", "answered", "reopened"] },
      },
    });
  });
});

describe("EscalationsRepository.findTrainerAssignment", () => {
  it("tra cứu trainer_assignments theo trainerId và cohortId", async () => {
    const $queryRaw = jest.fn().mockResolvedValue([{
      id: 11n,
      trainerId: 77n,
      cohortId: 7n,
      role: "mentor",
    }]);
    const repo = new EscalationsRepository({
      $queryRaw,
    } as unknown as PrismaService);

    const result = await repo.findTrainerAssignment(77n, 7n);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      id: 11n,
      trainerId: 77n,
      cohortId: 7n,
      role: "mentor",
    });
  });

  it("trả về null khi không tìm thấy trainer assignment", async () => {
    const $queryRaw = jest.fn().mockResolvedValue([]);
    const repo = new EscalationsRepository({
      $queryRaw,
    } as unknown as PrismaService);

    const result = await repo.findTrainerAssignment(99n, 7n);
    expect(result).toBeNull();
  });
});

describe("EscalationsRepository.updateTicketAssignedCas", () => {
  it("allowReassign=false (staff thường): where chỉ nhận 'open' với assignedTo null hoặc trùng assignee", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repo = new EscalationsRepository({
      escalationTicket: { updateMany },
    } as unknown as PrismaService);

    const count = await repo.updateTicketAssignedCas(501n, 77n, { allowReassign: false });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 501n,
        status: "open",
        OR: [{ assignedTo: null }, { assignedTo: 77n }],
      },
      data: {
        status: "assigned",
        assignedTo: 77n,
      },
    });
    expect(count).toBe(1);
  });

  it("allowReassign=true (admin): where cho phép 'open' hoặc 'assigned' đổi sang người khác", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repo = new EscalationsRepository({
      escalationTicket: { updateMany },
    } as unknown as PrismaService);

    const count = await repo.updateTicketAssignedCas(501n, 88n, { allowReassign: true });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 501n,
        OR: [
          { status: "open" },
          { status: "assigned", NOT: { assignedTo: 88n } },
        ],
      },
      data: {
        status: "assigned",
        assignedTo: 88n,
      },
    });
    expect(count).toBe(1);
  });
});

describe("EscalationsRepository finders select assignedTo", () => {
  it("findTicketOwnedByStudent includes assignedTo in select and output", async () => {
    const findFirst = jest.fn().mockResolvedValue({
      id: 501n,
      userId: 42n,
      cohortId: 7n,
      status: "open",
      reopenCount: 0,
      assignedTo: 77n,
    });
    const repo = new EscalationsRepository({
      escalationTicket: { findFirst },
    } as unknown as PrismaService);

    const res = await repo.findTicketOwnedByStudent(501n, 42n);
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 501n, userId: 42n },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        status: true,
        reopenCount: true,
        assignedTo: true,
      },
    });
    expect(res?.assignedTo).toBe(77n);
  });

  it("findTicketById includes assignedTo in select and output", async () => {
    const findUnique = jest.fn().mockResolvedValue({
      id: 501n,
      userId: 42n,
      cohortId: 7n,
      status: "open",
      reopenCount: 0,
      assignedTo: 77n,
    });
    const repo = new EscalationsRepository({
      escalationTicket: { findUnique },
    } as unknown as PrismaService);

    const res = await repo.findTicketById(501n);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 501n },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        status: true,
        reopenCount: true,
        assignedTo: true,
      },
    });
    expect(res?.assignedTo).toBe(77n);
  });

  it("findTicketByIdForAssignedStaff includes assignedTo in select and output", async () => {
    const findFirst = jest.fn().mockResolvedValue({
      id: 501n,
      userId: 42n,
      cohortId: 7n,
      status: "open",
      reopenCount: 0,
      assignedTo: null,
    });
    const repo = new EscalationsRepository({
      escalationTicket: { findFirst },
    } as unknown as PrismaService);

    const res = await repo.findTicketByIdForAssignedStaff(501n, 77n);
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: 501n,
        cohort: { trainerAssignments: { some: { trainerId: 77n } } },
      },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        status: true,
        reopenCount: true,
        assignedTo: true,
      },
    });
    expect(res?.assignedTo).toBeNull();
  });
});
