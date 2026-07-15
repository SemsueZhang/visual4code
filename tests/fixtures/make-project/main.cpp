#include "list.h"

int main() {
  Node* head = nullptr;
  append(head, 3);
  append(head, 8);
  return count(head) == 2 ? 0 : 1;
}
